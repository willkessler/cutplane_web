import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// The globe on the arranging rail drops what it's clicked on to the floor; the
// group-pick menu picks a group whole from any of its parts. Set SHOTS=dir to keep
// screenshots.
const SHOTS = process.env['SHOTS'];

async function open(page: Page, query: string) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1024, height: 700 });
  await page.goto(`/?still=1&${query}`);
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  return errors;
}

type P3 = [number, number, number];
type Pose = Partial<{ x: number; y: number; z: number; yaw: number; pitch: number }>;
const set = (page: Page, p: Pose) => page.evaluate((pp) => window.__cutplane!.set(pp), p);
const edit = (page: Page) => page.evaluate(() => window.__cutplane!.edit());
const falls = (page: Page) => page.evaluate(() => window.__cutplane!.falls());
const locate = <T>(page: Page, what: string) =>
  page.evaluate((w) => window.__cutplane!.locate(w), what) as Promise<T>;
/** Each object's lowest point above the floor, to the nearest unit, lowest first. */
const lows = async (page: Page) =>
  (await falls(page)).lows.map((y) => Math.round(y) + 0).sort((a, b) => a - b);
const click = async (page: Page, at: [number, number]) => {
  await set(page, { x: at[0], y: at[1] });
  await page.evaluate(() => window.__cutplane!.press());
  await page.evaluate(() => window.__cutplane!.release());
};

test('the globe drops the cube to the floor; undo lifts it back', async ({ page, browserName }) => {
  test.setTimeout(60_000);
  const errors = await open(page, 'sample=cube');
  await set(page, { yaw: -30, pitch: 15, z: 0 });
  await click(page, [0, 0]); // picked first: it falls out of its scale box
  expect((await edit(page)).picked).toEqual(['object']);
  expect((await edit(page)).boxes).toBe(1);
  // The cube is 200 across, about the middle of the room: 282 above the floor.
  expect((await falls(page)).aboveFloor).toBeCloseTo(282, 0);
  const rail = await locate<P3>(page, 'arrangepads');
  await click(page, [rail[0], rail[1]]);
  const pads = await locate<P3[]>(page, 'arrangers');
  expect(pads).toHaveLength(7);
  const globe = pads[6]!;
  await click(page, [globe[0], globe[1]]);
  await set(page, { x: 0, y: 0 });
  if (SHOTS && browserName === 'chromium') {
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: `${SHOTS}/globe-held.png` });
  }
  await click(page, [0, 0]);
  // Falling, it isn't hovered where it was, nor picked: its scale box is gone.
  expect((await edit(page)).hover).toBeNull();
  expect((await edit(page)).boxes).toBe(0);
  // Nor is that kept with it: saved now, it's as pickable as ever.
  expect(await page.evaluate(() => window.__cutplane!.saveText())).not.toContain('Nonselectable');
  // Each frame while it falls, it's cut where it has got to (one loop through the cube).
  // (Software rendering, as in CI's containers, can take longer a frame than the whole
  // fall: then it's over before the first look, with nothing to see.)
  const cuts = await page.evaluate(
    () =>
      new Promise<number[]>((done) => {
        const seen: number[] = [];
        const look = () => {
          const c = window.__cutplane!;
          const f = c.falls();
          if (f.active) seen.push(c.stats().loops);
          else if (seen.length > 0 || f.aboveFloor < 1.5) return done(seen);
          requestAnimationFrame(look);
        };
        look();
      }),
  );
  expect(cuts.every((n) => n === 1)).toBe(true);
  // (Software rendering, as in CI's containers, can take a while a frame.)
  // (A fall can be over between two looks, so wait for where it ends.)
  await expect
    .poll(async () => (await falls(page)).aboveFloor, { timeout: 30_000 })
    .toBeLessThan(1.5);
  await expect.poll(async () => (await falls(page)).active, { timeout: 30_000 }).toBe(false);
  if (SHOTS && browserName === 'chromium')
    await page.screenshot({ path: `${SHOTS}/globe-dropped.png` });
  // Straight down: it stays where it was across the room.
  const [mid] = (await falls(page)).mids;
  expect(Math.abs(mid![0]!)).toBeLessThan(1);
  expect(Math.abs(mid![2]!)).toBeLessThan(1);
  // Landed, it can be picked again.
  await set(page, { x: 0, y: mid![1]! });
  expect((await edit(page)).hover).not.toBeNull();
  // The first click picks it (in a scale box of its own, not one left from before).
  await click(page, [0, mid![1]!]);
  expect((await edit(page)).picked).toEqual(['object']);
  expect((await edit(page)).boxes).toBe(1);
  // One edit: one undo puts it back up.
  await page.keyboard.press('ControlOrMeta+KeyZ');
  await expect.poll(async () => Math.round((await falls(page)).aboveFloor)).toBe(282);
  expect(errors).toEqual([]);
});

test('dropped on another, it lands on top of it', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = await open(page, 'sample=cube');
  await set(page, { yaw: 0, pitch: 0, z: 0 });
  const rail = await locate<P3>(page, 'arrangepads');
  await click(page, [rail[0], rail[1]]);
  const globe = () => locate<P3[]>(page, 'arrangers').then((p) => p[6]!);
  const drop = async (at: [number, number]) => {
    const g = await globe();
    await click(page, [g[0], g[1]]);
    await click(page, at);
    await expect.poll(async () => (await falls(page)).active, { timeout: 30_000 }).toBe(false);
  };
  // The cube to the floor (its middle comes down from 0 to 282 lower).
  await drop([0, 0]);
  await expect.poll(async () => (await falls(page)).aboveFloor, { timeout: 30_000 }).toBeLessThan(1.5); // prettier-ignore
  // A copy (100 across and up), taken over it and up clear of it.
  await click(page, [0, -282]);
  await page.keyboard.press('KeyD');
  await set(page, { x: 150, y: -132 });
  await page.evaluate(() => window.__cutplane!.press());
  await set(page, { x: 100, y: -132 });
  await set(page, { x: 50, y: 68 });
  await page.evaluate(() => window.__cutplane!.release());
  expect(await lows(page)).toEqual([0, 300]);
  // Dropped (the globe by its key, V, this time), it comes to rest on the cube's top, not the floor.
  await page.keyboard.press('KeyV');
  await click(page, [50, 68]);
  await expect.poll(async () => (await falls(page)).active, { timeout: 30_000 }).toBe(false);
  await expect.poll(() => lows(page), { timeout: 30_000 }).toEqual([0, 200]);
  expect(errors).toEqual([]);
});

/** Once it is falling (the next frame that has it so), the crosshair to `at` and a press there. */
const pressWhileFalling = (page: Page, at: [number, number]) =>
  page.evaluate(
    (a) =>
      new Promise<boolean>((done) => {
        const look = () => {
          const c = window.__cutplane!;
          if (!c.falls().active) return requestAnimationFrame(look);
          c.set({ x: a[0], y: a[1] });
          c.press();
          done(c.falls().active);
        };
        look();
      }),
    at,
  );

test('what is falling can be taken hold of; a press on nothing lets it fall on', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors = await open(page, 'sample=cube');
  await set(page, { yaw: -30, pitch: 15, z: 0 });
  // Dropped (V), and caught at once by its middle: it stops there, picked.
  await page.keyboard.press('KeyV');
  await click(page, [0, 0]);
  expect(await pressWhileFalling(page, [0, -20])).toBe(false);
  expect((await edit(page)).picked).toEqual(['object']);
  // Dragged up out of its fall: it goes where it is taken, and stays.
  for (let y = -10; y <= 100; y += 10) await set(page, { x: 0, y });
  await page.evaluate(() => window.__cutplane!.release());
  expect((await falls(page)).active).toBe(false);
  expect((await falls(page)).aboveFloor).toBeGreaterThan(282);
  // Dropped again, and a press on nothing while it falls: it falls on to the floor.
  await click(page, [300, -150]); // (nothing picked)
  await page.keyboard.press('KeyV');
  const [mid] = (await falls(page)).mids;
  await click(page, [0, mid![1]!]);
  await pressWhileFalling(page, [300, -150]);
  await page.evaluate(() => window.__cutplane!.release());
  expect((await edit(page)).picked).toEqual([]);
  await expect.poll(async () => (await falls(page)).aboveFloor, { timeout: 30_000 }).toBeLessThan(1.5); // prettier-ignore
  await expect.poll(async () => (await falls(page)).active, { timeout: 30_000 }).toBe(false);
  expect(errors).toEqual([]);
});

test('"Groups pick whole" (the first choice): a click by a part\'s face picks its group', async ({
  page,
}) => {
  const errors = await open(page, 'sample=cube');
  await set(page, { yaw: -30, pitch: 20, z: 0 });
  // A copy grouped with the cube (as tools.spec does it).
  await click(page, [0, 0]);
  await page.keyboard.press('KeyD');
  await set(page, { x: -80, y: -80 });
  await page.evaluate(() => window.__cutplane!.press(true));
  await page.evaluate(() => window.__cutplane!.release());
  await page.keyboard.press('KeyG');
  expect((await edit(page)).objects).toBe(1);
  await click(page, [300, -150]); // nothing there: nothing picked
  // By the cube's right face: the group.
  await expect(page.locator('#groupPick')).toHaveValue('whole');
  await set(page, { x: 95, y: 0 });
  expect((await edit(page)).hover).toBe('object');
  await click(page, [95, 0]);
  expect((await edit(page)).picked).toEqual(['object']);
  await click(page, [300, -150]);
  // By part: its face, as the original picks.
  await page.locator('#settings summary').click();
  await page.locator('#groupPick').selectOption('parts');
  await set(page, { x: 96, y: 0 });
  expect((await edit(page)).hover).toBe('face');
  // The choice is kept.
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('#groupPick')).toHaveValue('parts');
  expect(errors).toEqual([]);
});

const doubleClick = async (page: Page, at: [number, number]) => {
  await set(page, { x: at[0], y: at[1] });
  await page.evaluate(() => window.__cutplane!.doubleClick());
};
const gravity = (page: Page) => page.evaluate(() => window.__cutplane!.gravity());
const settled = async (page: Page) =>
  expect.poll(async () => (await falls(page)).active, { timeout: 30_000 }).toBe(false);

/** Gravity always on (a double click with the globe), everything on the floor. */
async function alwaysFalling(page: Page) {
  await page.keyboard.press('KeyV');
  await doubleClick(page, [300, -150]); // nothing there
  expect((await gravity(page)).always).toBe(true);
  await expect.poll(() => lows(page), { timeout: 30_000 }).toEqual([0]);
  await settled(page);
}

test('a double click with the globe: gravity always; what is dragged dangles from a vertex', async ({
  page,
  browserName,
}) => {
  test.setTimeout(90_000);
  const errors = await open(page, 'sample=cube');
  await set(page, { yaw: -30, pitch: 15, z: 0 });
  await alwaysFalling(page);
  // The cube stands on the floor, -382 to -182. Taken by its front face's top right corner...
  await set(page, { z: 100, x: 100, y: -182 });
  await page.evaluate(() => window.__cutplane!.press());
  // ...and lifted: it swings round until it hangs from it, its middle below the corner.
  for (let y = -172; y <= 0; y += 8) await set(page, { x: 100, y });
  expect((await gravity(page)).dangling).toBe(true);
  await expect
    .poll(
      async () => {
        const [mid] = (await falls(page)).mids;
        return Math.round(Math.hypot(mid![0]! - 100, mid![2]! - 100) / 10);
      },
      { timeout: 30_000 },
    )
    .toBe(0);
  const [mid] = (await falls(page)).mids;
  expect(mid![1]!).toBeLessThan(-100); // well under the corner, held at 0
  if (SHOTS && browserName === 'chromium') await page.screenshot({ path: `${SHOTS}/dangle-vertex.png` }); // prettier-ignore
  // Let go, it falls.
  await page.evaluate(() => window.__cutplane!.release());
  expect((await gravity(page)).dangling).toBe(false);
  await expect.poll(async () => (await falls(page)).aboveFloor, { timeout: 30_000 }).toBeLessThan(1.5); // prettier-ignore
  expect(errors).toEqual([]);
});

test('dangling, it meets the other objects: let down onto the cube as it is carried, it tips and lies on it (new)', async ({
  page,
  browserName,
}) => {
  test.setTimeout(120_000);
  const errors = await open(page, 'sample=cube');
  await set(page, { yaw: -30, pitch: 15, z: 0 });
  await alwaysFalling(page);
  // A plate 300 long lying on the floor to the cube's right (the cube is -382 to -182 up).
  await page.evaluate(() => window.__cutplane!.direct('add', { kind: 'box', size: [300, 20, 100], center: [330, -372, 0] })); // prettier-ignore
  await settled(page);
  await expect.poll(() => lows(page), { timeout: 30_000 }).toEqual([0, 0]);
  // Taken near its left end, lifted: it hangs from there, among the others now.
  await set(page, { z: 0, x: 190, y: -372 });
  await page.evaluate(() => window.__cutplane!.press());
  const to = async (x: number, y: number) => {
    await set(page, { x, y });
    await page.waitForTimeout(16);
  };
  for (let y = -364; y <= 200; y += 8) await to(190, y);
  expect(await gravity(page)).toMatchObject({ dangling: true, among: true });
  await page.waitForTimeout(1500); // hanging still
  // Over the cube (it clears the top), let down till its foot is on it near the left edge...
  for (let x = 190; x >= -90; x -= 8) await to(x, 200);
  await page.waitForTimeout(1000);
  for (let y = 200; y >= 125; y -= 4) await to(-90, y);
  // ...and slid across and down: its foot catches, it tips and comes to lie on the top.
  for (let i = 1; i <= 150; i++) await to(-90 + 2 * i, 125 - (297 * i) / 150);
  await page.waitForTimeout(1500);
  if (SHOTS && browserName === 'chromium') await page.screenshot({ path: `${SHOTS}/dangle-onto.png` }); // prettier-ignore
  await page.evaluate(() => window.__cutplane!.release());
  expect((await gravity(page)).dangling).toBe(false);
  // Let go, it settles there: on the cube, a cube's height up, not on the floor.
  await settled(page);
  await expect.poll(() => lows(page), { timeout: 30_000 }).toEqual([0, 200]);
  expect(errors).toEqual([]);
});

test('held by an edge, it swings about the edge alone, which keeps its slant', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = await open(page, 'sample=cube');
  await set(page, { yaw: -30, pitch: 15, z: 0 });
  await alwaysFalling(page);
  // At the plane through its middle, the section's corner is on an edge running front to back.
  await set(page, { z: 0, x: 100, y: -182 });
  await page.evaluate(() => window.__cutplane!.press());
  for (let y = -172; y <= 0; y += 8) await set(page, { x: 100, y });
  // It turns an eighth of a turn about that edge: corner down, 283 across, still 200 deep.
  await expect
    .poll(async () => Math.round((await falls(page)).spans[0]![0]! / 10), { timeout: 30_000 })
    .toBe(28);
  expect((await falls(page)).spans[0]![2]!).toBeCloseTo(200, 0);
  await page.evaluate(() => window.__cutplane!.release());
  await expect.poll(async () => (await falls(page)).aboveFloor, { timeout: 30_000 }).toBeLessThan(1.5); // prettier-ignore
  // Gravity off again (another double click with the globe): a copy stays where it is put.
  await page.keyboard.press('KeyV');
  await doubleClick(page, [300, 150]);
  expect((await gravity(page)).always).toBe(false);
  expect(errors).toEqual([]);
});

test('with gravity always, a click to pick leaves things be; undo is not undone by gravity', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors = await open(page, 'sample=cube');
  await set(page, { yaw: -30, pitch: 15, z: 0 });
  await alwaysFalling(page);
  // A click picks it, and it stays picked (it's resting: it doesn't fall).
  await click(page, [0, -282]);
  await settled(page);
  expect((await edit(page)).picked).toEqual(['object']);
  // Undo the fall: back up in the air it stays.
  await page.keyboard.press('ControlOrMeta+KeyZ');
  await expect.poll(async () => Math.round((await falls(page)).aboveFloor)).toBe(282);
  await page.waitForTimeout(500);
  expect(Math.round((await falls(page)).aboveFloor)).toBe(282);
  expect(errors).toEqual([]);
});
