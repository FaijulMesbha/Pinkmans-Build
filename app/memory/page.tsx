import { redirect } from "next/navigation";
import { isGuestMode } from "@/src/server";
import { EmptySurface } from "@/components/waffle/empty-surface";
import { SearchBar } from "@/components/waffle/search-bar";

// MEMORY (segment 06, design §12.1) — the log itself lives in the Inbox; this
// destination hosts collections, related links and the "seen before" surface.
// Segment 26.3 mounts the search bar the segment-15 wave built but left
// unmounted (deviation 27): one box for a word or a description, grouped
// results, and a result opens the same entry/task drawer the Inbox and Today
// use. The quiet placeholder stays below it until collections land.
export default function MemoryPage() {
	// GUEST SESSION: Waffle is owner data — the guest lands on /graph.
	if (isGuestMode()) redirect("/graph");
	return (
		<div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 pb-10 pt-6 sm:px-6">
			<header className="flex items-baseline justify-between px-2">
				<h1 className="font-title text-2xl tracking-tight">Memory</h1>
				<span className="text-xs text-muted-foreground/60">Search what you kept</span>
			</header>
			<div className="px-2">
				<SearchBar placeholder="Search memory — a word, or describe it" />
			</div>
			<EmptySurface
				testid="memory-placeholder"
				title="Memory"
				line="Everything you capture lives in the Inbox."
				hint="Press ⌘⇧Space to capture"
			/>
		</div>
	);
}
