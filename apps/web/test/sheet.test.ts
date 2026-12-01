import { describe, expect, it } from 'vitest';
import { FIELDS, guess, parseCsv, plainNumber, TEMPLATE, toCsv, toRows } from '../src/lib/sheet';

describe('a CSV file as rows of text', () => {
  it('splits cells and lines, and keeps what stands in quotes', () => {
    expect(parseCsv('name,price\r\nRice,450.00\r\n"Tea, green","1,250.50"\r\n')).toEqual([['name', 'price'], ['Rice', '450.00'], ['Tea, green', '1,250.50']]);
    expect(parseCsv('a,b\n"said ""hello""","two\nlines"')).toEqual([['a', 'b'], ['said "hello"', 'two\nlines']]);
  });
  it('takes the divider the file uses, drops the mark at its start and empty lines', () => {
    expect(parseCsv('﻿name;price\n\nRice;450,00\n;\n')).toEqual([['name', 'price'], ['Rice', '450,00']]);
    expect(parseCsv('name\tprice\nRice\t450')).toEqual([['name', 'price'], ['Rice', '450']]);
    expect(parseCsv('')).toEqual([]);
  });
  it('is written back so that reading it gives the same table, Bangla included', () => {
    const table = [['name', 'note'], ['চাল', 'a "quoted", cell'], ['Tea', 'two\nlines']];
    expect(parseCsv(toCsv(table))).toEqual(table);
    expect(parseCsv(toCsv(TEMPLATE))).toEqual(TEMPLATE);
  });
});

describe('which column is what', () => {
  it('recognises the template, whatever the letter case and punctuation', () => {
    const all = guess(TEMPLATE[0]!);
    expect(Object.keys(all)).toHaveLength(FIELDS.length);
    expect(guess(['Item Name', 'MRP', 'Bar-Code', 'GROUP', 'something else'])).toEqual({ name: 0, price: 1, barcodes: 2, category: 3 });
    expect(guess(['পণ্যের নাম', 'দাম', 'বারকোড', 'ক্যাটাগরি'])).toEqual({ name: 0, price: 1, barcodes: 2, category: 3 });
  });
  it('leaves an unknown title unmatched and uses a column once', () => {
    expect(guess(['Artikel', 'Preis'])).toEqual({});
    expect(guess(['name', 'name'])).toEqual({ name: 0 });
  });
});

describe('the rows that are sent', () => {
  const table = [['Item', 'Price', 'Notes'], ['Rice', ' 450.00 ', 'x'], ['', '', 'only a note'], ['Tea', '', '']];
  it('carry the number a spreadsheet shows for the line, and only matched cells that hold something', () => {
    expect(toRows(table, { name: 0, price: 1 })).toEqual([{ row: 2, name: 'Rice', price: '450.00' }, { row: 4, name: 'Tea' }]);
  });
  it('are none when nothing is matched', () => {
    expect(toRows(table, {})).toEqual([]);
  });
});

describe('a number as the spreadsheet shows it', () => {
  it('leaves ordinary numbers exactly as they are written', () => {
    for (const text of ['450', '450.5', '10.37', '8941100000017', '0.07', '1000000']) expect(plainNumber(text)).toBe(text);
  });
  it('writes out an exponent and drops the tail a formula left', () => {
    expect(plainNumber('8.941100000017E12')).toBe('8941100000017');
    expect(plainNumber('10.369999999999999')).toBe('10.37');
    expect(plainNumber('0.30000000000000004')).toBe('0.3');
    expect(plainNumber('1E2')).toBe('100');
  });
});
