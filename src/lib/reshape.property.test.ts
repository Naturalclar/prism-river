import { describe, expect, it } from "vitest";
import {
  DRUM_VOICES,
  applyPreset,
  decodeDrumPattern,
  emptyPattern,
  encodeDrumPattern,
  expandPattern,
  gridColumns,
  patternBarsMax,
  patternSteps,
  reshapeDrums,
  reshapedSteps,
  setPatternBars,
  toggleStep,
  type DrumPattern,
} from "./drums";
import { barsToHold, stepSec } from "./grid";
import {
  NOTE_LENGTHS,
  clearRollNotes,
  decodeRoll,
  emptyRoll,
  encodeRoll,
  reshapeRoll,
  reshapedRollSteps,
  rollBarsMax,
  rollSteps,
  setRollBars,
  toMidiSong,
  toggleRollNote,
  type RollPattern,
} from "./pianoroll";

/**
 * 拍子の変更・小節数のスライダー・格子の編集・保存の往復を、でたらめな順に重ねても
 * 崩れない決めごと（#219）。小節数を減らして格子の外へ出した「取り置き」がある状態を
 * 必ず通るようにしてある——取り置きが絡むと、拍子の変更で空のはずの所へ音が出てくる
 * 間違いが起きやすい。
 *
 * (a) 拍子の変更は、鳴る音（どの音色がどのステップで）を 1 つも変えない。変わるのは
 *     尻の無音の長さだけ
 * (b) 拍子だけを続けて変えて元の拍子へ戻ると、パターンは元のものと同じ
 * (c) 取り置きは鳴らない。鳴る音は必ず格子の中・中身の長さ（span）の手前にある
 */

/** 再現できる乱数（mulberry32）。 */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 並びの数。1 つの並びは 24 手。CI の遅い機械でも数秒で終わる数にしてある。 */
const SEEDS = 200;

/** 1 小節のステップ数の候補（2/4・3/4・7/8・4/4・5/4・6/4 に当たる）。 */
const PERS = [8, 12, 14, 16, 20, 24];
const STEP = stepSec(120);

/* ── ドラム ──────────────────────────────────────────────────────────── */

/** 鳴る音。「音色:ステップ」を鳴る順に。 */
const heard = (p: DrumPattern) => expandPattern(p, 120).map((h) => `${h.voice}:${Math.round(h.atSec / STEP)}`);

function checkDrums(p: DrumPattern, label: string) {
  const total = patternSteps(p);
  const cols = gridColumns(p);
  expect(cols === p.stepsPerBar || cols === total, `${label}: 行は 1 小節ぶんか全長ぶん`).toBe(true);
  for (const voice of DRUM_VOICES) expect(p.hits[voice], label).toHaveLength(cols);
  expect(p.span > total - p.stepsPerBar && p.span <= total, `${label}: span は最後の小節に掛かる`).toBe(true);
  /* (c) 鳴る音は span の手前だけ。 */
  for (const h of expandPattern(p, 120)) expect(Math.round(h.atSec / STEP), label).toBeLessThan(p.span);
  if (p.kept) {
    expect(p.kept.from, `${label}: 取り置きは中身より先`).toBeGreaterThanOrEqual(p.span);
    expect(p.kept.span, label).toBeGreaterThan(p.kept.from);
    for (const voice of DRUM_VOICES) expect(p.kept.hits[voice], label).toHaveLength(p.kept.span - p.kept.from);
  }
  expect(decodeDrumPattern(encodeDrumPattern(p)), `${label}: 保存の往復`).toEqual(p);
}

function randomDrums(r: () => number): DrumPattern {
  const per = PERS[Math.floor(r() * PERS.length)];
  let p = emptyPattern(1 + Math.floor(r() * 4), per);
  for (let i = 0; i < 6; i++) p = toggleStep(p, DRUM_VOICES[Math.floor(r() * 4)], Math.floor(r() * per));
  return p;
}

describe("ドラム: 拍子・小節数・編集をでたらめに重ねても崩れない（#219）", () => {
  it(`${SEEDS} 通りの並びで (a)(b)(c) が成り立つ`, { timeout: 60_000 }, () => {
    let withKept = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const r = rng(seed);
      let p = randomDrums(r);
      checkDrums(p, `seed ${seed} 初期`);
      /* 拍子だけを続けて変えている間の、最初の形。別の操作が入ったら捨てる。 */
      let run: DrumPattern | null = null;
      for (let n = 0; n < 24; n++) {
        const label = `seed ${seed} #${n}`;
        const roll = r();
        const before = p;
        if (roll < 0.45) {
          const per = PERS[Math.floor(r() * PERS.length)];
          run ??= before;
          expect(reshapedSteps(before, per), `${label}: 長さの先読み`).toBe(patternSteps(reshapeDrums(before, per)));
          p = reshapeDrums(before, per);
          /* (a) 鳴る音は変わらない。格子は中身が入る最小の小節数。 */
          expect(heard(p), `${label}: 拍子 ${before.stepsPerBar} → ${per}`).toEqual(heard(before));
          expect(p.span, label).toBe(before.span);
          expect(p.bars, label).toBe(barsToHold(before.span, per));
          /* 取り置きはそのまま（出てこないし、減りもしない）。 */
          expect(p.kept, label).toEqual(before.kept);
          /* (b) 最初の拍子へ戻ったら、最初の形そのもの。 */
          if (per === run.stepsPerBar) expect(p, `${label}: 元の拍子へ戻った`).toEqual(run);
        } else {
          run = null;
          if (roll < 0.75) {
            const bars = 1 + Math.floor(r() * patternBarsMax(before));
            p = setPatternBars(before, bars);
            const cut = patternSteps(p);
            if (cut <= patternSteps(before)) {
              /* 減らす: 新しい格子の中の音だけが、そのまま残る。 */
              expect(heard(p), `${label}: 小節 ${before.bars} → ${bars}`).toEqual(
                heard(before).filter((h) => Number(h.split(":")[1]) < cut),
              );
            } else {
              /* 増やす: 今まで鳴っていた音は 1 つも欠けない。 */
              const now = new Set(heard(p));
              for (const h of heard(before)) expect(now.has(h), `${label}: ${h} が残る`).toBe(true);
            }
          } else if (roll < 0.95) {
            p = toggleStep(before, DRUM_VOICES[Math.floor(r() * 4)], Math.floor(r() * gridColumns(before)));
            expect(p.bars, label).toBe(before.bars);
          } else {
            p = applyPreset(before, "empty", { num: 4, den: 4 });
          }
        }
        if (p.kept) withKept++;
        checkDrums(p, label);
      }
    }
    /* 取り置きのある状態を十分に通っている（通っていなければ、この試験は R1 を見ていない）。 */
    expect(withKept).toBeGreaterThan(SEEDS);
  });

  it("減らしてから戻すと、間に拍子を何度変えていても、元の音が全部戻る", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = rng(seed * 7919);
      const src = reshapeDrums(randomDrums(r), PERS[Math.floor(r() * PERS.length)]);
      if (src.bars < 2) continue;
      let p = setPatternBars(src, 1 + Math.floor(r() * (src.bars - 1)));
      for (let n = 0; n < 5; n++) p = reshapeDrums(p, PERS[Math.floor(r() * PERS.length)]);
      p = reshapeDrums(p, src.stepsPerBar);
      expect(heard(setPatternBars(p, src.bars)), `seed ${seed}`).toEqual(heard(src));
    }
  });
});

/* ── 打ち込み ─────────────────────────────────────────────────────────── */

/** 鳴る音。「音程:頭のステップ:長さ（ステップ）」を鳴る順に。 */
const sung = (p: RollPattern) =>
  toMidiSong(p, 120).notes.map((n) => `${n.midi}:${Math.round(n.startSec / STEP)}:${Math.round(n.durSec / STEP)}`);

function checkRoll(p: RollPattern, label: string) {
  const total = rollSteps(p);
  expect(p.span > total - p.stepsPerBar && p.span <= total, `${label}: span は最後の小節に掛かる`).toBe(true);
  /* (c) 鳴る音は span の手前で始まり、span を越えて鳴らない。 */
  for (const n of p.notes) expect(n.step, label).toBeLessThan(p.span);
  for (const n of toMidiSong(p, 120).notes) {
    expect(Math.round((n.startSec + n.durSec) / STEP), label).toBeLessThanOrEqual(p.span);
  }
  expect(toMidiSong(p, 120).notes, label).toHaveLength(p.notes.length);
  if (p.kept) {
    expect(p.kept.from, `${label}: 取り置きは中身より先`).toBeGreaterThanOrEqual(p.span);
    for (const n of p.kept.notes) expect(n.step >= p.kept.from && n.step < p.kept.span, label).toBe(true);
  }
  expect(decodeRoll(encodeRoll(p)), `${label}: 保存の往復`).toEqual(p);
}

function randomRoll(r: () => number): RollPattern {
  const per = PERS[Math.floor(r() * PERS.length)];
  let p = emptyRoll(1 + Math.floor(r() * 4), per);
  for (let i = 0; i < 6; i++) {
    p = toggleRollNote(p, Math.floor(r() * rollSteps(p)), 60 + Math.floor(r() * 3), NOTE_LENGTHS[Math.floor(r() * 4)]);
  }
  return p;
}

describe("打ち込み: 拍子・小節数・編集をでたらめに重ねても崩れない（#219）", () => {
  it(`${SEEDS} 通りの並びで (a)(b)(c) が成り立つ`, { timeout: 60_000 }, () => {
    let withKept = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const r = rng(seed * 31 + 5);
      let p = randomRoll(r);
      checkRoll(p, `seed ${seed} 初期`);
      let run: RollPattern | null = null;
      for (let n = 0; n < 24; n++) {
        const label = `seed ${seed} #${n}`;
        const roll = r();
        const before = p;
        if (roll < 0.45) {
          const per = PERS[Math.floor(r() * PERS.length)];
          run ??= before;
          expect(reshapedRollSteps(before, per), `${label}: 長さの先読み`).toBe(rollSteps(reshapeRoll(before, per)));
          p = reshapeRoll(before, per);
          /* (a) 鳴る音（音程・頭・長さ）は変わらない。 */
          expect(sung(p), `${label}: 拍子 ${before.stepsPerBar} → ${per}`).toEqual(sung(before));
          expect(p.span, label).toBe(before.span);
          expect(p.bars, label).toBe(barsToHold(before.span, per));
          expect(p.kept, label).toEqual(before.kept);
          /* (b) */
          if (per === run.stepsPerBar) expect(p, `${label}: 元の拍子へ戻った`).toEqual(run);
        } else {
          run = null;
          if (roll < 0.75) {
            const bars = 1 + Math.floor(r() * rollBarsMax(before));
            p = setRollBars(before, bars);
            const cut = rollSteps(p);
            if (cut <= rollSteps(before)) {
              /* 減らす: 新しい格子の中で始まる音だけが残る（右端をまたぐ音は端で切れる）。 */
              expect(p.notes, `${label}: 小節 ${before.bars} → ${bars}`).toEqual(before.notes.filter((x) => x.step < cut));
            } else {
              /* 増やす: 今まであった音は 1 つも欠けない。 */
              for (const x of before.notes) expect(p.notes, `${label}: 音が残る`).toContainEqual(x);
            }
          } else if (roll < 0.95) {
            const kept = before.kept;
            p = toggleRollNote(before, Math.floor(r() * rollSteps(before)), 60 + Math.floor(r() * 3), NOTE_LENGTHS[Math.floor(r() * 4)]);
            /* 格子の中の編集は、中身より先（今の span より先）の取り置きに触らない（R4）。 */
            if (kept) expect(p.kept?.notes ?? [], label).toEqual(kept.notes.filter((x) => x.step >= p.span));
          } else {
            p = clearRollNotes(before);
            expect(p.kept, label).toBeUndefined();
          }
        }
        if (p.kept) withKept++;
        checkRoll(p, label);
      }
    }
    expect(withKept).toBeGreaterThan(SEEDS);
  });

  it("減らしてから戻すと、間に拍子を何度変えていても、元の音が全部戻る", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = rng(seed * 104729);
      const src = reshapeRoll(randomRoll(r), PERS[Math.floor(r() * PERS.length)]);
      if (src.bars < 2) continue;
      let p = setRollBars(src, 1 + Math.floor(r() * (src.bars - 1)));
      for (let n = 0; n < 5; n++) p = reshapeRoll(p, PERS[Math.floor(r() * PERS.length)]);
      p = reshapeRoll(p, src.stepsPerBar);
      expect(setRollBars(p, src.bars), `seed ${seed}`).toEqual(src);
    }
  });
});
