import { describe, expect, it } from 'vitest';
import { adjustment, checkCustomer, customerRows } from '../src/lib/customers';

describe('a customer as typed', () => {
  it('needs a name and a mobile number, written any way', () => {
    expect(checkCustomer({ name: 'Amina', phone: '+880 1712-345678' })).toEqual({});
    expect(checkCustomer({ name: ' ', phone: '01712345678' })).toEqual({ name: 'needAName' });
    expect(checkCustomer({ name: 'Amina', phone: '12345' })).toEqual({ phone: 'cuBadPhone' });
    expect(checkCustomer({ name: '', phone: '' })).toEqual({ name: 'needAName', phone: 'cuBadPhone' });
  });
});

describe('a file of customers', () => {
  it('is read by the words of its first row, in any order', () => {
    expect(customerRows([['Phone', 'Note', 'Name'], ['01712345678', 'Pays on Fridays', 'Amina'], ['', '', ''], ['01812345678', '', 'Babul']]))
      .toEqual([{ name: 'Amina', phone: '01712345678', note: 'Pays on Fridays' }, { name: 'Babul', phone: '01812345678' }]);
    expect(customerRows([['নাম', 'মোবাইল'], ['আমিনা', '01712345678']])).toEqual([{ name: 'আমিনা', phone: '01712345678' }]);
  });
  it('without such a row it is name, phone, note', () => {
    expect(customerRows([['Amina', '01712345678'], ['Babul', '01812345678', 'Wholesale']])).toEqual([{ name: 'Amina', phone: '01712345678' }, { name: 'Babul', phone: '01812345678', note: 'Wholesale' }]);
  });
  it('keeps a row it cannot make sense of, so the backend can report it by its number', () => {
    expect(customerRows([['Name', 'Phone'], ['No phone', ''], ['', '01712345678']])).toEqual([{ name: 'No phone', phone: '' }, { name: '', phone: '01712345678' }]);
    expect(customerRows([])).toEqual([]);
  });
});

describe('an adjustment of store credit', () => {
  it('is whole poisha with a sign', () => {
    expect(adjustment('give', '50')).toBe(5000);
    expect(adjustment('take', '12.5')).toBe(-1250);
    expect(adjustment('give', '1,250.75')).toBe(125075);
  });
  it('is nothing when it is no amount', () => {
    for (const typed of ['', '0', '0.00', '-5', 'ten', '1.234']) expect(adjustment('give', typed)).toBeNull();
  });
});
