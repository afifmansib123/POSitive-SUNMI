import { parseStatement } from './statement.js';

const error = (csv: string) => { try { parseStatement(csv); } catch (e: any) { return e.details; } };

describe('reading a provider statement', () => {
  it('reads amounts as text, to the poisha', () => {
    expect(parseStatement('reference,amount,fee\nTXN1,450.00,6.75\nTXN2,"1,200.5",0\nTXN3,7\n')).toEqual([
      { reference: 'TXN1', amount: 45000, fee: 675 }, { reference: 'TXN2', amount: 120050, fee: 0 }, { reference: 'TXN3', amount: 700, fee: 0 },
    ]);
    expect(parseStatement('reference,amount\nA,0.07')[0]).toEqual({ reference: 'A', amount: 7, fee: 0 }); // 0.07 * 100 is 7.000000000000001 in floating point
  });
  it('takes the columns in any order and ignores the others', () => {
    expect(parseStatement('﻿Date,Fee,Reference,Customer,Amount\r\n2026-11-29,1.50,TXN9,Karim,100.00\r\n')).toEqual([{ reference: 'TXN9', amount: 10000, fee: 150 }]);
  });
  it('says which line it could not read', () => {
    expect(error('')).toMatchObject({ line: 1 });
    expect(error('ref,amount\nA,1')).toMatchObject({ line: 1 });
    expect(error('reference,amount\nA,1\n,5')).toMatchObject({ line: 3, message: 'no reference' });
    expect(error('reference,amount\nA,12.345')).toMatchObject({ line: 2 });
    expect(error('reference,amount,fee\nA,10,x')).toMatchObject({ line: 2 });
  });
  it('refuses a decimal comma instead of reading a hundred times the amount', () => {
    expect(error('reference,amount\nA,"450,00"')).toMatchObject({ line: 2, message: 'the amount is not a number like 450.00' });
    expect(error('reference,amount,fee\nA,450.00,"6,75"')).toMatchObject({ line: 2, message: 'the fee is not a number like 6.75' });
    expect(parseStatement('reference,amount\nA,"1,25,000.50"')[0]!.amount).toBe(12_500_050); // lakh grouping is still read
  });
});
