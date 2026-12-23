//go:build !windows

package media

import "golang.org/x/sys/unix"

// diskFree is the space an ordinary process may still use on the disk holding path.
func diskFree(path string) (int64, error) {
	var stat unix.Statfs_t
	if err := unix.Statfs(path, &stat); err != nil {
		return 0, err
	}
	return int64(stat.Bavail) * int64(stat.Bsize), nil
}
