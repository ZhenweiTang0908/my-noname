import { ipcRenderer } from "electron";
import { app, getCurrentWindow } from "@electron/remote";

const publicSiteUrl = import.meta.env.VITE_NONAME_PUBLIC_SITE_URL;
if (publicSiteUrl) {
	(globalThis as any).nonamePublicSiteUrl = publicSiteUrl;
	(globalThis as any).nonameDefaultOnlineServer = publicSiteUrl;
}

(globalThis as any).nonameUpdater = Object.freeze({
	check: () => ipcRenderer.invoke("noname:update-check"),
	download: () => ipcRenderer.invoke("noname:update-download"),
	install: () => ipcRenderer.invoke("noname:update-install"),
});

ipcRenderer.on("noname:update-status", (_event, status) => {
	window.dispatchEvent(new CustomEvent("noname-update-status", { detail: status }));
	if (status?.status === "available" && confirm(`发现新版本 ${status.version}，现在下载吗？`)) {
		void ipcRenderer.invoke("noname:update-download");
	} else if (status?.status === "downloaded" && confirm(`版本 ${status.version} 已下载。现在重启并安装吗？`)) {
		void ipcRenderer.invoke("noname:update-install");
	}
});

const thisWindow = getCurrentWindow();

thisWindow.setAutoHideMenuBar(false);
thisWindow.setMenuBarVisibility(true);

thisWindow.on("leave-full-screen", () => {
	if (!thisWindow.isDestroyed()) {
		thisWindow.webContents.closeDevTools();
	} else {
		app.exit(0);
	}
});
