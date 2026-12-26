/** Immediate feedback while the session's record streams in (the heavy part
 *  is client-side formatting, so this only covers the navigation gap). */
export default function ChatLoading() {
	return (
		<div className="flex h-dvh items-center justify-center" aria-busy="true" aria-label="Opening session">
			<div className="size-5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground" />
		</div>
	);
}
