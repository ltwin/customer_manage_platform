//go:build !unix

package creativeimageedit

import (
	"os"
	"os/exec"
)

// configureSubprocess keeps inherited environment variables needed on non-Unix
// hosts (such as SystemRoot and PATH for DLL loading) while isolating temp dirs.
func configureSubprocess(cmd *exec.Cmd, dir string) {
	cmd.Env = append(os.Environ(), "TMPDIR="+dir, "TEMP="+dir, "TMP="+dir)
}

// processPeakRSSBytes returns 0 on non-Unix hosts where syscall.Rusage is
// unavailable.
func processPeakRSSBytes(_ *os.ProcessState) int64 {
	return 0
}
