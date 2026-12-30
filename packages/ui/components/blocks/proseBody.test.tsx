import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { renderProseBody } from './proseBody';

const html = (body: string) => renderToStaticMarkup(<>{renderProseBody({ body })}</>);

describe('renderProseBody lists', () => {
  test('`1)` numbers draw as an ordered list', () => {
    const out = html('1) first\n2) second');
    expect(out).toContain('<ol');
    expect(out.match(/<li/g)?.length).toBe(2);
    expect(out).not.toContain('1)');
  });

  test('`+` bullets draw as an unordered list', () => {
    const out = html('+ one\n+ two');
    expect(out).toContain('<ul');
    expect(out.match(/<li/g)?.length).toBe(2);
  });

  test('a `+` or `)` without a space stays text', () => {
    const out = html('+1 from me\n1)x');
    expect(out).not.toContain('<li');
    expect(out).toContain('+1 from me');
  });
});
