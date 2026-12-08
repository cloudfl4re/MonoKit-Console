//go:build windows

package app

import (
	"sync"
	"syscall"

	"github.com/egoist/mygo"
)

const (
	wmNCDestroy         = 0x0082
	wmSysCommand        = 0x0112
	scKeyMenu           = 0xF100
	menuGuardSubclassID = 0x4D4B4D47
)

var (
	comctl32DLL              = syscall.NewLazyDLL("comctl32.dll")
	procSetWindowSubclass    = comctl32DLL.NewProc("SetWindowSubclass")
	procRemoveWindowSubclass = comctl32DLL.NewProc("RemoveWindowSubclass")
	procDefSubclassProc      = comctl32DLL.NewProc("DefSubclassProc")

	menuGuardOnce     sync.Once
	menuGuardCallback uintptr
)

func menuGuardSubclassProc(hwnd, msg, wp, lp, id, _ uintptr) uintptr {
	switch uint32(msg) {
	case wmSysCommand:
		if wp&0xFFF0 == scKeyMenu {
			return 0
		}
	case wmNCDestroy:
		_, _, _ = procRemoveWindowSubclass.Call(hwnd, menuGuardCallback, id)
	}
	r, _, _ := procDefSubclassProc.Call(hwnd, msg, wp, lp)
	return r
}

func installWindowMenuGuard(win *mygo.Window) {
	if win == nil {
		return
	}
	mygo.RunOnMain(func() {
		hwnd := win.NativeHandle()
		if hwnd == 0 {
			return
		}
		menuGuardOnce.Do(func() {
			menuGuardCallback = syscall.NewCallback(menuGuardSubclassProc)
		})
		_, _, _ = procSetWindowSubclass.Call(hwnd, menuGuardCallback, menuGuardSubclassID, 0)
	})
}
