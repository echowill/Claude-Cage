//go:build darwin

package managedproxy

import (
	"context"
	"net"
	"sync"
	"syscall"
	"time"
)

var darwinPublicProbeTargets = []string{"223.5.5.5:443", "1.1.1.1:443"}

func probeDarwinInterfaceReachable(ctx context.Context, ifaceName string) bool {
	iface, err := net.InterfaceByName(ifaceName)
	if err != nil || iface.Index <= 0 {
		return false
	}
	probeCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()

	dialer := &net.Dialer{
		Timeout: 1500 * time.Millisecond,
		Control: func(network, address string, c syscall.RawConn) error {
			var sockErr error
			if err := c.Control(func(fd uintptr) {
				sockErr = syscall.SetsockoptInt(int(fd), syscall.IPPROTO_IP, syscall.IP_BOUND_IF, iface.Index)
			}); err != nil {
				return err
			}
			return sockErr
		},
	}

	okCh := make(chan bool, len(darwinPublicProbeTargets))
	var wg sync.WaitGroup
	for _, target := range darwinPublicProbeTargets {
		wg.Add(1)
		go func(addr string) {
			defer wg.Done()
			conn, err := dialer.DialContext(probeCtx, "tcp4", addr)
			if err == nil {
				_ = conn.Close()
				okCh <- true
				cancel()
			}
		}(target)
	}
	go func() {
		wg.Wait()
		close(okCh)
	}()
	for ok := range okCh {
		if ok {
			return true
		}
	}
	return false
}
