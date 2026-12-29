import { expect, test } from 'bun:test';
import { filmTime, seekFilm } from './film';
import { spread, timeAt, xOf, zoomAt } from './scale';

/** A film whose seeks land when told to, as a browser's do. */
class Film extends EventTarget {
  seeking = false;
  at = 0;
  get currentTime() {
    return this.at;
  }
  set currentTime(time: number) {
    this.at = time;
    this.seeking = true;
  }
  heard() {
    this.dispatchEvent(new Event('seeked'));
  }
}

test('a scrub ends on the last moment asked for, one seek at a time', () => {
  const film = new Film();
  const media = film as unknown as HTMLMediaElement;
  for (const time of [10, 11, 12]) seekFilm(media, time);
  expect(film.at).toBe(10);
  expect(filmTime(media)).toBe(12);
  film.seeking = false;
  film.heard();
  expect(film.at).toBe(12);
});

test('a moment asked for between the end of a seek and its event is not undone by one that waited', () => {
  const film = new Film();
  const media = film as unknown as HTMLMediaElement;
  seekFilm(media, 70);
  seekFilm(media, 74);
  film.seeking = false;
  seekFilm(media, 63);
  film.heard();
  expect(film.at).toBe(63);
});

test('zooming keeps the moment under the pointer, and a pixel reads back as its moment', () => {
  const span = 3600;
  const width = 1200;
  let view = { zoom: 1, scroll: 0 };
  const held = timeAt(300, view, span, width);
  for (let i = 0; i < 20; i++) view = zoomAt(view, 1.4, 300, span, width);
  expect(timeAt(300, view, span, width)).toBeCloseTo(held, 3);
  expect(xOf(held, view, span, width)).toBeCloseTo(300, 3);
});

test('comments near each other keep room to be pressed, in order, inside the strip', () => {
  const xs = spread([0, 1, 2, 990, 999, 1000], 16, 0, 980);
  for (let i = 1; i < xs.length; i++) expect(xs[i]! - xs[i - 1]!).toBeGreaterThanOrEqual(16);
  expect(xs[0]).toBe(0);
  expect(xs.at(-1)).toBe(980);
});
