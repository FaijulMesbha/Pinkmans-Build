/**
 * GET /api/remote-access/probe?url=http://<tailnet-or-lan-ip>:3081
 *
 * Host-only liveness probe for the Devices map's "other hosts" row: a laptop
 * running its own AppImage can ask whether another Waffle host is up without
 * pairing to it. The probe calls the target's credential-free /api/health.
 *
 * SSRF posture: the target must be an IPv4 literal on the owner's private
 * networks — loopback, RFC 1918, or Tailscale's CGNAT 100.64/10 — and must
 * carry no credentials. No DNS names (rebinding), no public addresses. A
 * paired client may not call this (x-lh-forwarded is refused), so the host
 * is never a general-purpose fetcher.
 */

export const dynamic = "force-dynamic";

const PRIVATE_HOST = /^(?:127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+)$/;

interface HealthLine {
	ok?: boolean;
	name?: string;
	platform?: string;
	version?: string | null;
	uptimeSec?: number;
}

export async function GET(request: Request) {
	if (request.headers.get("x-lh-forwarded") !== null) {
		return Response.json({ error: "not found" }, { status: 404 });
	}
	const raw = new URL(request.url).searchParams.get("url");
	if (raw === null || raw.trim() === "") {
		return Response.json({ error: "url is required" }, { status: 400 });
	}
	let target: URL;
	try {
		target = new URL(raw.trim());
	} catch {
		return Response.json({ error: "url is not a valid URL" }, { status: 400 });
	}
	if (target.protocol !== "http:" && target.protocol !== "https:") {
		return Response.json({ error: "url must be http or https" }, { status: 400 });
	}
	if (target.username !== "" || target.password !== "") {
		return Response.json({ error: "credentials in the URL are refused" }, { status: 400 });
	}
	if (!PRIVATE_HOST.test(target.hostname)) {
		return Response.json(
			{ error: "only a private or Tailscale IPv4 address can be probed" },
			{ status: 400 },
		);
	}

	const started = Date.now();
	try {
		const response = await fetch(`${target.origin}/api/health`, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(2_500),
		});
		if (!response.ok) {
			return Response.json({
				reachable: false,
				url: target.origin,
				error: `host answered HTTP ${response.status}`,
				latencyMs: Date.now() - started,
			});
		}
		const health = (await response.json()) as HealthLine;
		if (health.ok !== true) {
			return Response.json({
				reachable: false,
				url: target.origin,
				error: "host answered, but not as a LearnHarness host",
				latencyMs: Date.now() - started,
			});
		}
		return Response.json({
			reachable: true,
			url: target.origin,
			host: {
				name: typeof health.name === "string" ? health.name : target.hostname,
				platform: typeof health.platform === "string" ? health.platform : null,
				version: typeof health.version === "string" ? health.version : null,
				uptimeSec: typeof health.uptimeSec === "number" ? health.uptimeSec : null,
			},
			latencyMs: Date.now() - started,
		});
	} catch (error) {
		return Response.json({
			reachable: false,
			url: target.origin,
			error:
				error instanceof Error && error.name === "TimeoutError"
					? "no answer within 2.5 s"
					: "the host could not be reached",
			latencyMs: Date.now() - started,
		});
	}
}
