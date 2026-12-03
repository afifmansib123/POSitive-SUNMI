'use client';

import { PAPER_DOTS, type Block, type Receipt } from '@positive/documents';
import qrcode from 'qrcode-generator';

// A receipt drawn on the screen from the same blocks a terminal draws on paper (WS-103: a
// template is previewed in the back office). The blocks come from packages/documents; this
// file only places them, with the terminal's own measures (ReceiptRenderer.kt): the paper's
// width in dots as pixels, the four sizes of type, ten dots between columns.
//
// It is a preview, not the paper: the fonts are the browser's, and a picture is shown in
// greys where the printer has only black dots. What a terminal prints is seen on the
// terminal ("Receipt on paper", with its test print).
const SIZES = { s: 20, m: 24, l: 30, xl: 42 } as const;

function Qr({ value, px }: { value: string; px: number }) {
  const code = qrcode(0, 'M');
  code.addData(value);
  code.make();
  const n = code.getModuleCount();
  const dot = Math.max(1, Math.floor(px / n)); // whole dots a module, as on the paper
  const cells: string[] = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (code.isDark(y, x)) cells.push(`M${x * dot} ${y * dot}h${dot}v${dot}h-${dot}z`);
  return <svg data-block="qr" data-value={value} width={n * dot} height={n * dot} viewBox={`0 0 ${n * dot} ${n * dot}`} style={{ display: 'block', margin: '8px auto' }} role="img" aria-label={value}><path d={cells.join('')} fill="#000" /></svg>;
}

function Piece({ b, width }: { b: Block; width: number }) {
  if (b.t === 'text') return <div data-block="text" style={{ fontSize: SIZES[b.size ?? 'm'], fontWeight: b.bold ? 700 : 400, textAlign: b.align ?? 'left' }}>{b.text}</div>;
  if (b.t === 'cols') {
    const total = b.cells.reduce((a, c) => a + c.w, 0);
    return (
      <div data-block="cols" style={{ display: 'flex', gap: 10, fontSize: SIZES[b.size ?? 'm'] }}>
        {b.cells.map((c, i) => <div key={i} style={{ flex: `0 0 calc(${(c.w / total) * 100}% - ${(10 * (b.cells.length - 1)) / b.cells.length}px)`, minWidth: 0, textAlign: c.align ?? 'left', fontWeight: c.bold ? 700 : 400 }}>{c.text}</div>)}
      </div>
    );
  }
  if (b.t === 'rule') return <div data-block="rule" style={{ height: 14, display: 'flex', alignItems: 'center' }}><div style={{ flex: 1, borderTop: `2px ${b.dashed ? 'dashed' : 'solid'} #000` }} /></div>;
  if (b.t === 'qr') return <Qr value={b.value} px={b.px ?? 200} />;
  // eslint-disable-next-line @next/next/no-img-element -- the shop's own picture, served through this app's /api
  if (b.t === 'picture') return <img data-block="picture" src={b.src} alt="" style={{ display: 'block', margin: '6px auto', maxWidth: (width * (b.width ?? 100)) / 100, height: 'auto', filter: 'grayscale(1)' }} />;
  if (b.t === 'feed') return <div data-block="feed" style={{ height: b.lines * 24 }} />;
  // bars: none of the three papers with a template has any; said, not drawn
  return <div data-block="barcode" style={{ textAlign: 'center', fontSize: SIZES.s }}>||| {b.value} |||</div>;
}

// `fit`: the width on the screen. The paper is laid out at its own width in dots and scaled
// as a whole, so a line breaks on the screen where it breaks on the paper.
export function Paper({ receipt, fit, id }: { receipt: Receipt; fit: number; id: string }) {
  const width = PAPER_DOTS[receipt.paper];
  const scale = fit / (width + 32);
  return (
    <div className="paper-frame" data-testid={id} data-paper={receipt.paper} style={{ width: fit }}>
      <div className="paper" style={{ width, zoom: scale }}>
        {receipt.blocks.map((b, i) => <Piece key={i} b={b} width={width} />)}
      </div>
    </div>
  );
}
