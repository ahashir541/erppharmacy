import { describe, expect, it } from 'vitest';
import { findHeaderRow, parsePasted, suggestMapping } from '../src/catalogue.ts';

describe('importing medicine lists the way shops really have them', () => {
  it('reads headers that only contain a known word', () => {
    const m = suggestMapping(['Sr #', 'Item Description', 'Company Name', 'Retail Price (Rs)', 'Exp. Date', 'Batch #', 'Closing Stock']);
    expect(m.brand_name).toBe(1);
    expect(m.manufacturer).toBe(2);
    expect(m.retail_price).toBe(3);
    expect(m.expiry_date).toBe(4);
    expect(m.batch_number).toBe(5);
    expect(m.stock_qty).toBe(6);
  });

  it('finds the column names under a title and address', () => {
    const rows = [
      ['ABC Distributors, Lahore'], ['Stock list as on 01-12-2026'], [],
      ['Product Name', 'Pack', 'Qty', 'Rate'], ['Panadol 500mg', '10x20', '12', '380'],
    ];
    expect(findHeaderRow(rows)).toBe(3);
  });

  it('keeps the first row when it already is the header', () => {
    expect(findHeaderRow([['Medicine name', 'Price', 'Quantity'], ['Panadol', '380', '5']])).toBe(0);
  });

  it('reads cells pasted from Excel', () => {
    expect(parsePasted('Name\tPrice\r\nPanadol 500mg\t380\r\n\r\nRisek 20mg\t195\r\n')).toEqual([['Name', 'Price'], ['Panadol 500mg', '380'], ['Risek 20mg', '195']]);
  });
});
