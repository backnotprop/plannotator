import { describe, expect, test } from "bun:test";
import { decideDrag, dragProgress, releaseOpens } from "./edgeSwipe";

describe("decideDrag", () => {
	test.each<{ name: string; dx: number; dy: number; opening: boolean; want: boolean | null }>([
		{ name: "too short to tell", dx: 6, dy: 2, opening: true, want: null },
		{ name: "right from the edge opens", dx: 14, dy: 3, opening: true, want: true },
		{ name: "left from the edge is not the sheet's", dx: -14, dy: 3, opening: true, want: false },
		{ name: "a scroll down is not the sheet's", dx: 6, dy: 20, opening: true, want: false },
		{ name: "a diagonal under the ratio is not the sheet's", dx: 11, dy: 10, opening: true, want: false },
		{ name: "left on the open sheet closes", dx: -14, dy: 2, opening: false, want: true },
		{ name: "right on the open sheet is not the sheet's", dx: 14, dy: 2, opening: false, want: false },
	])("$name", ({ dx, dy, opening, want }) => {
		expect(decideDrag(dx, dy, opening)).toBe(want);
	});
});

describe("dragProgress", () => {
	test.each<{ name: string; from: number; dx: number; want: number }>([
		{ name: "follows the finger", from: 0, dx: 130, want: 0.5 },
		{ name: "never past open", from: 0.8, dx: 200, want: 1 },
		{ name: "never past closed", from: 0.2, dx: -200, want: 0 },
		{ name: "closing from open", from: 1, dx: -65, want: 0.75 },
	])("$name", ({ from, dx, want }) => {
		expect(dragProgress(from, dx, 260)).toBeCloseTo(want);
	});
});

describe("releaseOpens", () => {
	test.each<{ name: string; progress: number; speed: number; want: boolean }>([
		{ name: "a slow release past half opens", progress: 0.6, speed: 0, want: true },
		{ name: "a slow release short of half closes", progress: 0.4, speed: 0, want: false },
		{ name: "a flick open opens from a little way", progress: 0.15, speed: 0.8, want: true },
		{ name: "a flick closed closes from most of the way", progress: 0.9, speed: -0.8, want: false },
	])("$name", ({ progress, speed, want }) => {
		expect(releaseOpens(progress, speed)).toBe(want);
	});
});
