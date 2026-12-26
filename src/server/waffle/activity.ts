import { newId } from "../../core/waffle/ids.ts";
import { waffleDb } from "./db.ts";

export function writeActivity(input: {
	now: Date;
	deviceId?: string | null;
	kind: string;
	entityType: string;
	entityId: string;
	payload: Record<string, unknown>;
}): void {
	waffleDb()
		.prepare(
			"INSERT INTO activity (id, at, device_id, kind, entity_type, entity_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?)",
		)
		.run(
			newId(input.now.getTime()),
			input.now.toISOString(),
			input.deviceId ?? null,
			input.kind,
			input.entityType,
			input.entityId,
			JSON.stringify(input.payload),
		);
}
