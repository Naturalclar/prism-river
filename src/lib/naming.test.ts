import { describe, expect, it } from "vitest";
import { nextNumber } from "./naming";

describe("nextNumber", () => {
  it("何も無ければ 1 から", () => {
    expect(nextNumber([], "録音")).toBe(1);
    expect(nextNumber(["backing", "vocal"], "録音")).toBe(1);
  });

  it("今ある最大の番号の次（復元したプロジェクトの名前と重ならない）", () => {
    expect(nextNumber(["録音 1", "backing", "録音 3"], "録音")).toBe(4);
  });

  it("空いた番号は埋めない", () => {
    expect(nextNumber(["録音 2"], "録音")).toBe(3);
  });

  it("コピーや、元ファイル名（拡張子・周の番号つき）も同じ番号として数える", () => {
    expect(nextNumber(["録音 2 のコピー"], "録音")).toBe(3);
    expect(nextNumber(["録音 4.webm", "録音 6-2.wav"], "録音")).toBe(7);
  });

  it("別の種類の名前は数えない（「MIDI 録音」は「録音」ではない）", () => {
    expect(nextNumber(["MIDI 録音 5", "ドラム 9"], "録音")).toBe(1);
    expect(nextNumber(["MIDI 録音 5", "録音 2"], "MIDI 録音")).toBe(6);
  });

  it("2桁以上の番号も数として比べる", () => {
    expect(nextNumber(["ドラム 9", "ドラム 10"], "ドラム")).toBe(11);
  });

  it("名前を付け替えたトラックは数えない", () => {
    expect(nextNumber(["リードボーカル", "録音1", "録音"], "録音")).toBe(1);
  });
});
