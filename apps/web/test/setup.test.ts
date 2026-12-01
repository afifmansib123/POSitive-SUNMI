import { describe, expect, it } from 'vitest';
import { loginOf, parseRate, rateText, SETTING_FORMS, settingText, settingValue } from '../src/lib/setup';

describe('a rate in a form', () => {
  it('is read to whole basis points, with at most two decimals', () => {
    expect(['15', '7.5', '0', '1.85', '100', ' 5.25 ', '0.01'].map(parseRate)).toEqual([1500, 750, 0, 185, 10000, 525, 1]);
  });
  it('is refused when it is not a rate from 0 to 100', () => {
    for (const text of ['', '101', '100.01', '7.555', '-5', '5,5', 'five', '.5', '5.', '1e2']) expect(parseRate(text), text).toBeNull();
  });
  it('starts as the text of the stored rate and reads back to it', () => {
    expect([1500, 750, 0, 185, 1, 10000].map(rateText)).toEqual(['15', '7.5', '0', '1.85', '0.01', '100']);
    for (const points of [0, 1, 10, 185, 750, 1500, 9999, 10000]) expect(parseRate(rateText(points))).toBe(points);
  });
});

describe('what an employee signs in with', () => {
  it('is a mobile number or an e-mail address', () => {
    expect(loginOf(' 01711000000 ')).toEqual({ phone: '01711000000' });
    expect(loginOf('karim@shop.example')).toEqual({ email: 'karim@shop.example' });
    for (const text of ['', '0171100000', '01211000000', '+8801711000000', 'karim', 'karim@shop', 'a b@shop.example']) expect(loginOf(text), text).toBeNull();
  });
});

describe('a setting in a form', () => {
  const form = (key: string) => SETTING_FORMS[key]!;
  it('goes to text and back to the value it was', () => {
    const stored: [string, unknown][] = [
      ['selling.auto_print_receipt', false], ['selling.request_timeout_seconds', 5], ['stock.oversell_policy', 'pin'], ['tax.buyer_details_threshold', 2_500_000],
      ['payment.cash_rounding_unit', 100], ['scale.weight_label_prefix', ''], ['scale.weight_label_prefix', '21'], ['scale.weight_label_item_digits', 6],
    ];
    for (const [key, value] of stored) expect(settingValue(form(key), settingText(form(key), value)), key).toEqual({ value });
  });
  it('keeps a number a number and a text of digits a text', () => {
    expect(settingValue(form('payment.cash_rounding_unit'), '25')).toEqual({ value: 25 });
    expect(settingValue(form('scale.weight_label_prefix'), '25')).toEqual({ value: '25' });
  });
  it('reads an amount as whole poisha, never through a fraction', () => {
    expect(settingValue(form('tax.buyer_details_threshold'), '30000.50')).toEqual({ value: 3_000_050 });
    expect(settingValue(form('tax.buyer_details_threshold'), '30000,50')).toBeNull();
  });
  it('refuses what the setting cannot be', () => {
    expect(settingValue(form('selling.request_timeout_seconds'), '0')).toBeNull();
    expect(settingValue(form('selling.request_timeout_seconds'), '31')).toBeNull();
    expect(settingValue(form('selling.request_timeout_seconds'), '2.5')).toBeNull();
    expect(settingValue(form('stock.oversell_policy'), 'sometimes')).toBeNull();
    expect(settingValue(form('scale.weight_label_prefix'), '29')).toBeNull();
  });
});
