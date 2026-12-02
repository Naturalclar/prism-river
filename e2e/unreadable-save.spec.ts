import { readFileSync } from "node:fs";
import { closeMenu, expect, load, makeTone, menu, menuItem, openMenu, savedProject, test, type Page } from "./helpers";
import { makeGarbage } from "./fixture";
import { readZip } from "../src/lib/zip";

/**
 * #273: 端末内の保存（IndexedDB）が「あるのに読めない」とき、次の編集の自動保存で
 * 黙って上書きしない。自動保存を止めて起動し、利用者に「書き出す」か「捨てる」かを選ばせる。
 */

type RawSave = { json: unknown; audioId: unknown; audio: { key: number; size: number; bytes: number[] }[] } | null;

/** IndexedDB の中身をそのまま読む（アプリの decodeMeta を通さない）。 */
async function rawSave(page: Page): Promise<RawSave> {
  return page.evaluate(
    () =>
      new Promise<RawSave>((resolve, reject) => {
        const open = indexedDB.open("prism-river");
        open.addEventListener("error", () => reject(open.error));
        open.addEventListener("success", () => {
          const db = open.result;
          const tx = db.transaction(["project", "audio"]);
          const rec = tx.objectStore("project").get("current");
          const keys = tx.objectStore("audio").getAllKeys();
          const vals = tx.objectStore("audio").getAll();
          tx.addEventListener("complete", async () => {
            db.close();
            if (!rec.result) return resolve(null);
            const audio = await Promise.all(
              (vals.result as Blob[]).map(async (b, i) => ({
                key: keys.result[i] as number,
                size: b.size,
                bytes: Array.from(new Uint8Array(await b.arrayBuffer()).slice(0, 64)),
              })),
            );
            resolve({ json: rec.result.json, audioId: rec.result.audioId, audio });
          });
          tx.addEventListener("abort", () => reject(tx.error));
        });
      }),
  );
}

/** 保存を手で置く。`audio` は base64 のバイト列（並びの番号がキー）。 */
async function plantSave(page: Page, json: string, audio: string[]) {
  await page.evaluate(
    ({ json: meta, audio: blobs }) =>
      new Promise<void>((resolve, reject) => {
        /* 起動時の復元が DB とストアを作り終えている前提（版 2）。 */
        const open = indexedDB.open("prism-river", 2);
        open.addEventListener("upgradeneeded", () => {
          if (!open.result.objectStoreNames.contains("audio")) open.result.createObjectStore("audio");
          if (!open.result.objectStoreNames.contains("project")) open.result.createObjectStore("project");
        });
        open.addEventListener("error", () => reject(open.error));
        open.addEventListener("success", () => {
          const db = open.result;
          const tx = db.transaction(["project", "audio"], "readwrite");
          tx.objectStore("audio").clear();
          blobs.forEach((b64, i) =>
            tx.objectStore("audio").put(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]), i),
          );
          tx.objectStore("project").put({ json: meta, audioId: "planted" }, "current");
          tx.addEventListener("complete", () => {
            db.close();
            resolve();
          });
          tx.addEventListener("abort", () => reject(tx.error));
        });
      }),
    { json, audio },
  );
}

const b64 = (path: string) => readFileSync(path).toString("base64");

/** 読める保存のメタ（1 本・テイク無し）を作る。アプリに書かせてから読む。 */
async function validMeta(page: Page, name: string) {
  await load(page, [makeTone(name, 440, 1)]);
  await expect.poll(async () => savedProject(page), { timeout: 15_000 }).not.toBeNull();
  const meta = (await savedProject(page))!;
  /* まっさらに戻す（このあと手で置く保存を、アプリの状態が書き換えないように）。 */
  await page.evaluate(() => localStorage.setItem("prism-river.autosave", "off"));
  await page.reload();
  await page.evaluate(() => localStorage.removeItem("prism-river.autosave"));
  return meta;
}

/** 壊れた保存の種類ごとの置き方。返すのはログに出るはずの理由の一部。 */
const BROKEN: { name: string; plant: (page: Page) => Promise<string> }[] = [
  {
    name: "メタが壊れている（JSON として読めない）",
    plant: async (page) => {
      await plantSave(page, '{"version":3,"tracks":[', [b64(makeTone("u-meta.wav", 440, 1))]);
      return "壊れています";
    },
  },
  {
    name: "新しい版で書かれている",
    plant: async (page) => {
      const meta = await validMeta(page, "u-ver.wav");
      await plantSave(page, JSON.stringify({ ...meta, version: 99 }), [b64(makeTone("u-ver.wav", 440, 1))]);
      return "新しい版（v99）";
    },
  },
  {
    name: "音声が欠けている（#189 の状況）",
    plant: async (page) => {
      const meta = await validMeta(page, "u-gone.wav");
      await plantSave(page, JSON.stringify(meta), []);
      return "音声";
    },
  },
  {
    name: "音声がデコードできない（#189 の状況）",
    plant: async (page) => {
      const meta = await validMeta(page, "u-bad.wav");
      await plantSave(page, JSON.stringify(meta), [b64(makeGarbage("u-bad.wav"))]);
      return "復元に失敗しました";
    },
  },
];

for (const c of BROKEN) {
  test(`読めない保存（${c.name}）は、トラックを足しても上書きされない`, async ({ page }) => {
    const reason = await c.plant(page);
    const before = await rawSave(page);
    expect(before).not.toBeNull();

    await page.reload();
    await expect(page.getByTestId("log")).toContainText(reason, { timeout: 15_000 });
    await expect(page.getByTestId("log")).toContainText("自動保存を止めています");
    await openMenu(page, "プロジェクト");
    await expect(page.getByTestId("autosave")).toHaveText(/停止中/);
    await expect(page.getByTestId("autosave")).toHaveAttribute("aria-checked", "false");
    await closeMenu(page);

    /* 1 本足して、自動保存の待ち時間（1.2 秒）を十分に過ぎても元のまま。 */
    await load(page, [makeTone("u-new.wav", 660, 1)]);
    await page.waitForTimeout(2500);
    expect(await rawSave(page)).toEqual(before);

    /* リロードしても同じ状態で起動する（読めない保存が残っている）。 */
    await page.reload();
    await expect(page.getByTestId("log")).toContainText("自動保存を止めています", { timeout: 15_000 });
    expect(await rawSave(page)).toEqual(before);
  });
}

test("「読めなかった保存を書き出す」で、IndexedDB の中身がそのまま .prism で降りてくる", async ({ page }) => {
  /* JSON としては読めるが、decodeMeta は通らない（トラックの項目が足りない）。 */
  const json = '{"version":3,"tracks":[{"srcName":"keep.wav"}]}';
  const wav = makeTone("u-export.wav", 440, 1);
  await plantSave(page, json, [b64(wav), b64(makeGarbage("u-export2.bin", 100))]);
  await page.reload();
  await expect(page.getByTestId("log")).toContainText("自動保存を止めています", { timeout: 15_000 });

  const download = page.waitForEvent("download");
  await menu(page, "プロジェクト", "読めなかった保存を書き出す（.prism）");
  const d = await download;
  expect(d.suggestedFilename()).toMatch(/\.prism$/);
  const path = await d.path();
  if (!path) throw new Error("download path unavailable");
  await expect(page.getByTestId("log")).toContainText("読めなかった保存を書き出しました");

  const entries = readZip(new Uint8Array(readFileSync(path)));
  const meta = entries.find((e) => e.name === "project.json");
  /* メタは直さず、壊れたまま入る。 */
  expect(new TextDecoder().decode(meta?.data)).toBe(json);
  /* 音声は並びの番号で入る。名前が分かるもの（0 番）はその拡張子、分からないものは .bin。 */
  const audio = entries.filter((e) => e.name.startsWith("audio/")).map((e) => e.name);
  expect(audio).toEqual(["audio/0.wav", "audio/1.bin"]);
  expect(Buffer.from(entries.find((e) => e.name === "audio/0.wav")!.data).equals(readFileSync(wav))).toBe(true);

  /* 書き出しても保存は消えないし、自動保存も止まったまま。 */
  expect(await rawSave(page)).not.toBeNull();
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("autosave")).toHaveText(/停止中/);
});

test("版が新しいだけの保存を書き出すと、直ったビルドで開ける形（音声の名前つき）になる", async ({ page }) => {
  const meta = await validMeta(page, "u-newer.wav");
  const newer = JSON.stringify({ ...meta, version: 99 });
  await plantSave(page, newer, [b64(makeTone("u-newer.wav", 440, 1))]);
  await page.reload();
  await expect(page.getByTestId("log")).toContainText("自動保存を止めています", { timeout: 15_000 });

  const download = page.waitForEvent("download");
  await menu(page, "プロジェクト", "読めなかった保存を書き出す（.prism）");
  const path = await (await download).path();
  if (!path) throw new Error("download path unavailable");
  const entries = readZip(new Uint8Array(readFileSync(path)));
  expect(entries.map((e) => e.name)).toEqual(["project.json", "audio/0.wav"]);
  expect(new TextDecoder().decode(entries[0].data)).toBe(newer);
});

test("「捨てて新しく始める」は確認してから消し、その後は自動保存が今までどおり動く", async ({ page }) => {
  await plantSave(page, "not json", [b64(makeTone("u-drop.wav", 440, 1))]);
  await page.reload();
  await expect(page.getByTestId("log")).toContainText("自動保存を止めています", { timeout: 15_000 });
  const before = await rawSave(page);

  /* やめれば何も消えない。 */
  page.once("dialog", (d) => {
    expect(d.message()).toContain("読めなかった保存");
    void d.dismiss();
  });
  await menu(page, "プロジェクト", "読めなかった保存を捨てて新しく始める");
  await expect(page.getByTestId("log")).toContainText("捨てるのをやめました");
  expect(await rawSave(page)).toEqual(before);

  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "読めなかった保存を捨てて新しく始める");
  await expect(page.getByTestId("log")).toContainText("読めなかった保存を捨てました");
  expect(await rawSave(page)).toBeNull();
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("autosave")).toHaveText("自動保存 ON");
  await expect(page.getByRole("menuitem", { name: /読めなかった保存/ })).toHaveCount(0);
  await closeMenu(page);

  await load(page, [makeTone("u-after.wav", 550, 1)]);
  await expect.poll(async () => (await savedProject(page))?.tracks[0]?.name, { timeout: 15_000 }).toBe("u-after");
  await page.reload();
  await expect(page.getByTestId("track-head")).toHaveText([/u-after/], { timeout: 15_000 });
});

test("保存が無い初回起動では、今までどおり自動保存が動く", async ({ page }) => {
  await expect(page.getByTestId("log")).not.toContainText("自動保存を止めています");
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("autosave")).toHaveText("自動保存 ON");
  await expect(page.getByRole("menuitem", { name: /読めなかった保存/ })).toHaveCount(0);
  await closeMenu(page);
  await load(page, [makeTone("u-first.wav", 440, 1)]);
  await expect.poll(async () => (await savedProject(page))?.tracks[0]?.name, { timeout: 15_000 }).toBe("u-first");
});

test("読めない保存があるうちは、新規プロジェクトも手動保存も確認してから置き換える", async ({ page }) => {
  await plantSave(page, "not json", [b64(makeTone("u-np.wav", 440, 1))]);
  await page.reload();
  await expect(page.getByTestId("log")).toContainText("自動保存を止めています", { timeout: 15_000 });
  const before = await rawSave(page);

  /* .prism の読み込みや音声の追加では、読めない保存は置き換わらない。 */
  await load(page, [makeTone("u-np2.wav", 330, 1)]);
  await expect(page.getByTestId("log")).toContainText("読めなかった保存を守るため");

  /* 手動保存はやめれば書かない。 */
  page.once("dialog", (d) => {
    expect(d.message()).toContain("読めなかった保存");
    void d.dismiss();
  });
  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("保存をやめました");
  expect(await rawSave(page)).toEqual(before);

  /* 新規プロジェクトも、読めない保存を消すと分かる確認を出す。 */
  page.once("dialog", (d) => {
    expect(d.message()).toContain("読めなかった保存");
    void d.dismiss();
  });
  await (await menuItem(page, "プロジェクト", "新規プロジェクト")).click();
  await expect(page.getByTestId("log")).toContainText("新規プロジェクトをやめました");
  expect(await rawSave(page)).toEqual(before);

  /* 手動保存を認めれば上書きし、以後は自動保存も戻る。 */
  page.once("dialog", (d) => void d.accept());
  await menu(page, "プロジェクト", "プロジェクトを保存（この端末）");
  await expect(page.getByTestId("log")).toContainText("プロジェクトを保存しました");
  await expect.poll(async () => (await savedProject(page))?.tracks[0]?.name).toBe("u-np2");
  await openMenu(page, "プロジェクト");
  await expect(page.getByTestId("autosave")).toHaveText("自動保存 ON");
});
