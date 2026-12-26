/**
 * The desktop folder-sync bridge's shape (electron/preload.cjs ↔
 * electron/folder-sync.cjs). Kept in lib/ so both the Electron-backed
 * Settings section and the Window declaration can share it without pulling
 * a component into a type position.
 */

export interface FolderSyncItem {
	/** Path relative to the sync root. */
	path: string;
	name: string;
	subject: string;
	status: "importing" | "done" | "failed";
	error?: string;
	nodes?: number;
	at: string;
}

export interface FolderSyncLastRun {
	at: string;
	imported: number;
	failed: number;
	skipped: number;
	error?: string;
}

export interface FolderSyncStatus {
	enabled: boolean;
	folder: string | null;
	running: boolean;
	lastRun: FolderSyncLastRun | null;
	items: FolderSyncItem[];
}
