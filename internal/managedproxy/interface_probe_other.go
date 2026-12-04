//go:build !darwin

package managedproxy

import "context"

func probeDarwinInterfaceReachable(context.Context, string) bool {
	return false
}
