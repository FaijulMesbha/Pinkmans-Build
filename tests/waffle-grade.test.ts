/**
 * Segment 13 · task 13.2 — the grade arithmetic (design §8.6: "a
 * calculation, never a judgment").
 *
 * Pure core only: no data dir, no database. The hand-computed weighted
 * averages below are the acceptance's "matches a hand-computed weighted
 * average to 0.01" (brief 13.2, Acceptance).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { computeGrade } = await import("../src/core/waffle/grade.ts");

describe("computeGrade", () => {
	it("matches a hand-computed weighted average", () => {
		// 20% at 80/100 → 80; 30% at 45/50 → 90; 50% not yet graded.
		const grade = computeGrade([
			{ weightPct: 20, maxScore: 100, score: 80 },
			{ weightPct: 30, maxScore: 50, score: 45 },
			{ weightPct: 50, maxScore: 100, score: null },
		]);
		// earned = (20×80 + 30×90) / 50 = 86
		assert.equal(grade.earnedPct, 86);
		assert.equal(grade.gradedWeightPct, 50);
		assert.equal(grade.remainingWeightPct, 50);
		assert.equal(grade.projectedPct, 86, "the current average carried onto the rest");
		assert.equal(grade.letter, "B");
		assert.ok(Math.abs((grade.earnedPct ?? 0) - 86) < 0.01);
	});

	it("treats a missing maxScore as a percentage score", () => {
		const grade = computeGrade([{ weightPct: 100, maxScore: null, score: 75 }]);
		assert.equal(grade.earnedPct, 75);
		assert.equal(grade.projectedPct, 75);
	});

	it("returns null — never 0 — when nothing is scored", () => {
		const grade = computeGrade([
			{ weightPct: 40, maxScore: 100, score: null },
			{ weightPct: 60, maxScore: 100, score: null },
		]);
		assert.equal(grade.earnedPct, null);
		assert.equal(grade.gradedWeightPct, 0);
		assert.equal(grade.remainingWeightPct, 100);
		assert.equal(grade.projectedPct, null);
		assert.equal(grade.letter, null);
	});

	it("returns nulls for a course with no weighted assessments", () => {
		const grade = computeGrade([
			{ weightPct: null, maxScore: 100, score: 90 },
			{ weightPct: 0, maxScore: 100, score: 50 },
		]);
		assert.deepEqual(grade, {
			earnedPct: null,
			gradedWeightPct: 0,
			remainingWeightPct: 0,
			projectedPct: null,
			letter: null,
		});
		assert.deepEqual(computeGrade([]), {
			earnedPct: null,
			gradedWeightPct: 0,
			remainingWeightPct: 0,
			projectedPct: null,
			letter: null,
		});
	});

	it("grades a fully graded course and reports no remaining weight", () => {
		const grade = computeGrade([
			{ weightPct: 40, maxScore: 100, score: 70 },
			{ weightPct: 60, maxScore: 100, score: 90 },
		]);
		// (40×70 + 60×90) / 100 = 82
		assert.equal(grade.earnedPct, 82);
		assert.equal(grade.gradedWeightPct, 100);
		assert.equal(grade.remainingWeightPct, 0);
		assert.equal(grade.projectedPct, 82);
		assert.equal(grade.letter, "B");
	});

	it("keeps the weighted average inside 0.01 on awkward weights", () => {
		// 15% at 83/100 = 83; 35% at 71/80 = 88.75; 50% ungraded.
		const grade = computeGrade([
			{ weightPct: 15, maxScore: 100, score: 83 },
			{ weightPct: 35, maxScore: 80, score: 71 },
			{ weightPct: 50, maxScore: 100, score: null },
		]);
		// (15×83 + 35×88.75) / 50 = 87.025
		assert.ok(grade.earnedPct !== null);
		assert.ok(Math.abs(grade.earnedPct - 87.025) < 0.01);
	});

	it("maps the calculated average to the letter bands", () => {
		const letter = (score: number): string | null =>
			computeGrade([{ weightPct: 100, maxScore: 100, score }]).letter;
		assert.equal(letter(100), "A");
		assert.equal(letter(90), "A");
		assert.equal(letter(89.5), "B");
		assert.equal(letter(80), "B");
		assert.equal(letter(70), "C");
		assert.equal(letter(60), "D");
		assert.equal(letter(59.9), "F");
		assert.equal(letter(0), "F");
	});
});
