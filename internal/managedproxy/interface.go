package managedproxy

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net"
	"net/netip"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"go.yaml.in/yaml/v3"
)

var (
	runDarwinNetworksetup = func(ctx context.Context) ([]byte, error) {
		return exec.CommandContext(ctx, "/usr/sbin/networksetup", "-listallhardwareports").Output()
	}
	runDarwinRoute = func(ctx context.Context) ([]byte, error) {
		return exec.CommandContext(ctx, "/sbin/route", "-n", "get", "default").Output()
	}
	runDarwinPublicRoute = func(ctx context.Context) ([]byte, error) {
		return exec.CommandContext(ctx, "/sbin/route", "-n", "get", "1.1.1.1").Output()
	}
	runDarwinScutilNWI = func(ctx context.Context) ([]byte, error) {
		return exec.CommandContext(ctx, "/usr/sbin/scutil", "--nwi").Output()
	}
	probeDarwinInterface = probeDarwinInterfaceReachable
	listNetInterfaces    = net.Interfaces
	netInterfaceAddrs    = func(iface net.Interface) ([]net.Addr, error) {
		return iface.Addrs()
	}
)

// PhysicalInterface uses the system's preferred reachable IPv4 hardware port.
// A route through utun is not a physical uplink, even when it is the default.
func PhysicalInterface(ctx context.Context) (string, error) {
	if runtime.GOOS == "windows" {
		return windowsPhysicalInterface(ctx)
	}
	if runtime.GOOS == "linux" {
		return linuxPhysicalInterface(ctx)
	}
	if runtime.GOOS != "darwin" {
		return "", errors.New("物理网卡识别当前支持 macOS")
	}
	return darwinPhysicalInterface(ctx)
}

func darwinPhysicalInterface(ctx context.Context) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	hardware, err := runDarwinNetworksetup(ctx)
	if err != nil {
		return "", errors.New("无法读取物理网卡，请检查主机网络后重试")
	}
	route, _ := runDarwinRoute(ctx)
	nwi, err := runDarwinScutilNWI(ctx)
	if err != nil {
		return "", errors.New("无法读取系统网络状态，请检查主机网络或重启 Cage 后重试")
	}
	usable := map[string]bool{}
	usableIPs := map[string][]netip.Addr{}
	interfaces, err := listNetInterfaces()
	if err != nil {
		return "", err
	}
	for _, iface := range interfaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addresses, _ := netInterfaceAddrs(iface)
		for _, address := range addresses {
			ip, _, err := net.ParseCIDR(address.String())
			if err == nil && ip.To4() != nil && !ip.IsLinkLocalUnicast() && !ip.IsUnspecified() {
				usable[iface.Name] = true
				if addr, ok := netip.AddrFromSlice(ip.To4()); ok {
					usableIPs[iface.Name] = append(usableIPs[iface.Name], addr)
				}
			}
		}
	}
	physical, err := selectPhysicalInterface(string(route), string(hardware), string(nwi), usable)
	if err != nil {
		return "", err
	}
	return darwinCorporateTunnelFallback(ctx, physical, usableIPs), nil
}

var (
	macUtunInterface  = regexp.MustCompile(`(?i)^utun[0-9]+$`)
	fakeIPv4Prefix    = netip.MustParsePrefix("198.18.0.0/15")
	darwinTunnelCache struct {
		mu       sync.Mutex
		physical string
		tunnel   string
		selected string
		at       time.Time
	}
)

const darwinTunnelCacheTTL = 30 * time.Second

func isCorporateTunnelCandidate(name string, addrs []netip.Addr) bool {
	if !macUtunInterface.MatchString(name) || len(addrs) == 0 {
		return false
	}
	for _, addr := range addrs {
		if fakeIPv4Prefix.Contains(addr) || tailscaleIPv4Prefix.Contains(addr) {
			return false
		}
	}
	return true
}

func parseRouteInterface(output string) string {
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(line)
		if len(fields) == 2 && fields[0] == "interface:" {
			return fields[1]
		}
	}
	return ""
}

// On corporate macOS hosts behind a ZTNA/VPN tunnel (e.g. iOA, GlobalProtect,
// Zscaler) that installs split-default routes on a utun interface while the
// corporate LAN firewalls direct public egress on en*, fall back to that utun
// only when the physical uplink cannot reach the public internet and the utun
// is neither a fake-ip proxy TUN (198.18.0.0/15) nor Tailscale (100.64.0.0/10).
func darwinCorporateTunnelFallback(ctx context.Context, physical string, usableIPs map[string][]netip.Addr) string {
	pubRoute, err := runDarwinPublicRoute(ctx)
	if err != nil {
		return physical
	}
	tunnel := parseRouteInterface(string(pubRoute))
	if tunnel == "" || tunnel == physical || !isCorporateTunnelCandidate(tunnel, usableIPs[tunnel]) {
		return physical
	}
	darwinTunnelCache.mu.Lock()
	if darwinTunnelCache.physical == physical && darwinTunnelCache.tunnel == tunnel && time.Since(darwinTunnelCache.at) < darwinTunnelCacheTTL {
		cached := darwinTunnelCache.selected
		darwinTunnelCache.mu.Unlock()
		return cached
	}
	darwinTunnelCache.mu.Unlock()

	probeCtx, cancel := context.WithTimeout(ctx, 1800*time.Millisecond)
	defer cancel()
	var physicalOK, tunnelOK bool
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		physicalOK = probeDarwinInterface(probeCtx, physical)
	}()
	go func() {
		defer wg.Done()
		tunnelOK = probeDarwinInterface(probeCtx, tunnel)
	}()
	wg.Wait()

	selected := physical
	if !physicalOK && tunnelOK {
		selected = tunnel
	}
	darwinTunnelCache.mu.Lock()
	darwinTunnelCache.physical = physical
	darwinTunnelCache.tunnel = tunnel
	darwinTunnelCache.selected = selected
	darwinTunnelCache.at = time.Now()
	darwinTunnelCache.mu.Unlock()
	return selected
}

// macOS also exposes packet tunnels, bridges, VM links, AWDL and other
// service interfaces through network tools. They can carry an IPv4 address,
// but they are not a physical uplink and must not become the proxy's binding.
var macVirtualInterface = regexp.MustCompile(`(?i)^(?:utun|bridge|vmen|vmenet|vmnet|tap|lima|awdl|llw|p2p|gif|stf|anpi|ap)[0-9]+$`)

func isVirtualMACInterface(name string) bool {
	return macVirtualInterface.MatchString(name)
}

func selectPhysicalInterface(route, hardware, nwi string, usable map[string]bool) (string, error) {
	if strings.TrimSpace(nwi) == "" {
		return "", errors.New("无法读取系统网络状态，请检查主机网络或重启 Cage 后重试")
	}
	candidates := map[string]*uplink{}
	for _, line := range strings.Split(hardware, "\n") {
		fields := strings.Fields(line)
		if len(fields) == 2 && fields[0] == "Device:" {
			candidates[fields[1]] = &uplink{Name: fields[1], Physical: !isVirtualMACInterface(fields[1]), IPv4: usable[fields[1]]}
		}
	}
	// scutil lists interfaces in network priority order. Only its reachable
	// IPv4 section is relevant to the proxy's IPv4 infrastructure transport.
	inIPv4, listed := false, ""
	position := uint64(0)
	for _, line := range strings.Split(nwi, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "IPv4 network interface information") {
			inIPv4 = true
		} else if strings.HasPrefix(line, "IPv6 network interface information") {
			break
		}
		if !inIPv4 {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) >= 3 && fields[1] == ":" && fields[2] == "flags" {
			listed = fields[0]
		}
		if c := candidates[listed]; c != nil && !c.Routed && strings.HasPrefix(line, "reach") && strings.Contains(line, "(Reachable)") {
			position++
			c.Routed, c.Metric = true, position
		}
	}
	// The interface of the default route comes before the priority order.
	for _, line := range strings.Split(route, "\n") {
		fields := strings.Fields(line)
		if len(fields) == 2 && fields[0] == "interface:" {
			if c := candidates[fields[1]]; c != nil {
				c.Metric = 0
			}
		}
	}
	if name, ok := bestUplink(candidates); ok {
		return name, nil
	}
	return "", errors.New("未找到可用的物理 IPv4 网卡；Cage 外网保持关闭，请连接网络后重试")
}

// BindInterface changes only the core's host transport. MATCH routing and
// proxy credentials remain intact; this does not create a guest direct route.
// Direct proxy nodes whose literal server IP is routed via Tailscale or a
// directly attached private subnet on another host interface get a per-node
// interface-name so they follow the host's route to that node while DNS and
// public proxy nodes remain pinned to the physical uplink.
func BindInterface(data []byte, name string) ([]byte, error) {
	if name == "" {
		return nil, errors.New("缺少物理网卡，不能启动代理")
	}
	var config map[string]any
	if err := yaml.Unmarshal(data, &config); err != nil || config == nil {
		return nil, errors.New("代理运行配置无效")
	}
	config["interface-name"] = name
	// Older imports may carry a node-level binding, which overrides the global.
	// This pass writes the runtime copy of every node, so nodes imported by
	// earlier versions also get their SSH host key algorithms here.
	var resolver *nodeInterfaceResolver
	if nodes, ok := config["proxies"].([]any); ok {
		for _, item := range nodes {
			if node, ok := item.(map[string]any); ok {
				server, _ := node["server"].(string)
				dialerProxy, _ := node["dialer-proxy"].(string)
				if routed := resolveNodeInterface(server, dialerProxy, name, &resolver); routed != "" {
					node["interface-name"] = routed
				} else if _, bound := node["interface-name"]; bound {
					node["interface-name"] = name
				}
				pinSSHHostKeyAlgorithms(node)
			}
		}
	}
	return yaml.Marshal(config)
}

// Address checks also protect old runtime files. A malformed per-node route
// makes BindingMatches fail, but must not hide a retired local server.
type routeField struct {
	value   string
	invalid bool
}

func (f *routeField) UnmarshalYAML(node *yaml.Node) error {
	f.invalid = node.Decode(&f.value) != nil
	return nil
}

type runtimeBindings struct {
	Interface string `yaml:"interface-name"`
	Proxies   []struct {
		Server      string     `yaml:"server"`
		DialerProxy routeField `yaml:"dialer-proxy"`
		Interface   routeField `yaml:"interface-name"`
	} `yaml:"proxies"`
}

// A service monitors one active runtime. Keep only the routing fields of
// the most recently decoded file; every reader still checks the file bytes.
var lastBindings parsedConfig[*runtimeBindings]

func readRuntimeBindings(path string) (*runtimeBindings, error) {
	return lastBindings.read(path, math.MaxInt64, func(data []byte) (*runtimeBindings, error) {
		var config runtimeBindings
		err := yaml.Unmarshal(data, &config)
		return &config, err
	})
}

func BoundInterface(path string) (string, error) {
	config, err := readRuntimeBindings(path)
	if err != nil {
		return "", err
	}
	local := newLocalServers()
	for _, proxy := range config.Proxies {
		if local.contains(proxy.Server) {
			return "", ErrLocalProxyNode
		}
	}
	return config.Interface, nil
}

// BindingMatches reports whether the runtime config at path matches both the
// expected physical uplink and any per-node host route interfaces (such as
// Tailscale or directly attached private subnets) for direct proxy nodes.
func BindingMatches(path, physical string) bool {
	if physical == "" {
		return false
	}
	config, err := readRuntimeBindings(path)
	if err != nil || config.Interface != physical {
		return false
	}
	local := newLocalServers()
	var resolver *nodeInterfaceResolver
	for _, proxy := range config.Proxies {
		if proxy.DialerProxy.invalid || proxy.Interface.invalid || local.contains(proxy.Server) {
			return false
		}
		want := resolveNodeInterface(proxy.Server, proxy.DialerProxy.value, physical, &resolver)
		have := proxy.Interface.value
		if have == physical {
			have = ""
		}
		if have != want {
			return false
		}
	}
	return true
}

// InterfaceAvailable reports whether the named host interface currently exists,
// is up and running (carrier active), is not loopback, and holds at least one
// routable IPv4 address. It uses in-process OS calls only (no subprocesses).
func InterfaceAvailable(name string) bool {
	if name == "" {
		return false
	}
	interfaces, err := listNetInterfaces()
	if err != nil {
		return false
	}
	for _, iface := range interfaces {
		if iface.Name != name || iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagRunning == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addresses, err := netInterfaceAddrs(iface)
		if err != nil {
			return false
		}
		for _, address := range addresses {
			ip, _, err := net.ParseCIDR(address.String())
			if err == nil && ip.To4() != nil && !ip.IsLinkLocalUnicast() && !ip.IsLoopback() && !ip.IsUnspecified() {
				return true
			}
		}
		return false
	}
	return false
}

// StaleInterfaceError reports that the proxy core's runtime config is bound to
// an interface or per-node host route that no longer matches the host's current
// network uplink.
type StaleInterfaceError struct {
	Bound   string
	Current string
}

func (e *StaleInterfaceError) Error() string {
	if e.Bound != "" && e.Current != "" && e.Bound != e.Current {
		return fmt.Sprintf("代理核心当前绑定的出口网卡（%s）已失效或不再是默认物理网卡（当前为 %s）；请重启代理核心以重新绑定", e.Bound, e.Current)
	}
	return "代理核心当前绑定的出口网卡或节点路由接口已变化；请重启代理核心以重新绑定"
}

// CheckInterfaceBinding verifies that the runtime config at configPath still
// matches the host's current physical uplink and per-node host routes.
func CheckInterfaceBinding(ctx context.Context, configPath string) error {
	return checkInterfaceBindingWith(ctx, configPath, PhysicalInterface, BindingMatches)
}

func checkInterfaceBindingWith(
	ctx context.Context,
	configPath string,
	physical func(context.Context) (string, error),
	matches func(string, string) bool,
) error {
	bound, err := BoundInterface(configPath)
	if err != nil {
		return err
	}
	current, err := physical(ctx)
	if err != nil {
		return err
	}
	if !matches(configPath, current) {
		return &StaleInterfaceError{Bound: bound, Current: current}
	}
	return nil
}
