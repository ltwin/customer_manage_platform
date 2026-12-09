//go:build unix

package creativeimageedit

import (
	"os"
	"os/exec"
	"runtime"
	"syscall"
)

// configureSubprocess puts the child in its own process group so cancellation
// kills anything it spawned, and gives it a private temporary environment.
func configureSubprocess(cmd *exec.Cmd, dir string) {
	cmd.Env = []string{"TMPDIR=" + dir, "HOME=" + dir}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
}

// processPeakRSSBytes normalizes ru_maxrss, which Linux reports in KiB and
// Darwin in bytes.
func processPeakRSSBytes(state *os.ProcessState) int64 {
	if state == nil {
		return 0
	}
	usage, ok := state.SysUsage().(*syscall.Rusage)
	if !ok || usage == nil {
		return 0
	}
	if runtime.GOOS == "darwin" {
		return usage.Maxrss
	}
	return usage.Maxrss * 1024
}
