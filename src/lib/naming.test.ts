import { describe, expect, it } from "vitest";
import { limitTrackName, nextNumber, normalizeTrackName, TRACK_NAME_MAX, trackNameIsCut } from "./naming";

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

/* #253: 改名しても、アプリが付ける連番の名前とぶつからない。 */
describe("nextNumber と改名した名前", () => {
  it("連番の名前へ改名したら、その番号の次から付ける", () => {
    expect(nextNumber(["録音 7", "backing"], "録音")).toBe(8);
    expect(nextNumber(["ドラム 3 (Kick)", "ドラム 1"], "ドラム")).toBe(4);
  });

  it("連番の名前を別の名前に変えても、元ファイル名が残っていれば番号は使い回さない", () => {
    /* Engine は録音トラックのテイクの元ファイル名（`録音 1.webm`）も一緒に渡す。 */
    expect(nextNumber(["Vocal", "録音 1.webm"], "録音")).toBe(2);
  });

  it("「◯◯ のコピー」は元の名前の番号として数える（複製した名前と新しい連番が並ばない）", () => {
    expect(nextNumber(["Vocal のコピー", "録音 2 のコピー"], "録音")).toBe(3);
  });
});

describe("normalizeTrackName", () => {
  it("前後の空白を落とし、改行・タブ・連続した空白は空白 1 つに寄せる", () => {
    expect(normalizeTrackName("  Vocal ", "録音 1")).toBe("Vocal");
    expect(normalizeTrackName("Lead\n\tVo  x", "録音 1")).toBe("Lead Vo x");
    expect(normalizeTrackName("\u3000ボーカル\u3000", "録音 1")).toBe("ボーカル");
  });

  it("空・空白だけなら元の名前を返す", () => {
    expect(normalizeTrackName("", "録音 1")).toBe("録音 1");
    expect(normalizeTrackName("   \n", "録音 1")).toBe("録音 1");
  });

  it("見えない書式文字だけの名前も空として扱う", () => {
    for (const invisible of ["\u200B", "\u2060\u200D\u00AD", " \u200B \uFEFF"]) {
      expect(normalizeTrackName(invisible, "録音 1"), JSON.stringify(invisible)).toBe("録音 1");
    }
  });

  it("見える文字に付いた書式文字は消さない（ZWJ でつないだ絵文字を壊さない）", () => {
    const family = "👨\u200D👩\u200D👧\u200D👦";
    expect(normalizeTrackName(family, "x")).toBe(family);
    expect(normalizeTrackName("Vo\u200B", "x")).toBe("Vo\u200B");
  });

  it(`上限は ${TRACK_NAME_MAX} 文字（書記素で数え、絵文字の途中で切らない）`, () => {
    expect(TRACK_NAME_MAX).toBe(40);
    expect(normalizeTrackName("a".repeat(TRACK_NAME_MAX + 5), "x")).toBe("a".repeat(TRACK_NAME_MAX));
    expect(normalizeTrackName("あ".repeat(TRACK_NAME_MAX), "x")).toBe("あ".repeat(TRACK_NAME_MAX));
    expect(normalizeTrackName("🥁".repeat(TRACK_NAME_MAX + 1), "x")).toBe("🥁".repeat(TRACK_NAME_MAX));
    const family = "👨\u200D👩\u200D👧\u200D👦";
    expect(normalizeTrackName(family.repeat(TRACK_NAME_MAX + 3), "x")).toBe(family.repeat(TRACK_NAME_MAX));
  });

  it("上限で切った端が空白なら、それも落とす", () => {
    expect(normalizeTrackName(`${"a".repeat(TRACK_NAME_MAX - 1)} b`, "x")).toBe("a".repeat(TRACK_NAME_MAX - 1));
  });
});

describe("limitTrackName", () => {
  it("上限で切るだけで、空白は触らない", () => {
    expect(limitTrackName(" a ")).toBe(" a ");
    expect(limitTrackName(`ab${"🥁".repeat(60)}`)).toBe(`ab${"🥁".repeat(TRACK_NAME_MAX - 2)}`);
  });
});

describe("trackNameIsCut", () => {
  it("整えたあとで上限を超えるときだけ true（前後の空白ぶんは数えない）", () => {
    expect(trackNameIsCut("a".repeat(TRACK_NAME_MAX))).toBe(false);
    expect(trackNameIsCut(`  ${"a".repeat(TRACK_NAME_MAX)}   `)).toBe(false);
    expect(trackNameIsCut(`a${"  b".repeat(3)}`)).toBe(false);
    expect(trackNameIsCut("a".repeat(TRACK_NAME_MAX + 1))).toBe(true);
    expect(trackNameIsCut("🥁".repeat(TRACK_NAME_MAX))).toBe(false);
    expect(trackNameIsCut("🥁".repeat(TRACK_NAME_MAX + 1))).toBe(true);
  });
});
