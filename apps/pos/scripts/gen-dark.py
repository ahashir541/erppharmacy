"""Generate apps/pos/src/theme-dark-auto.css: dark versions of every hard-coded light colour in
styles.css and office/office.css. Run from apps/pos/src."""
import colorsys, re, sys

FILES = ['styles.css', 'office/office.css']
SKIP_SEL = re.compile(r"data-theme|\.receipt|\.rc-|\.qr\b|@|print|keyframes|^from$|^to$|^\d+%|\.wa-preview|\.udhaar-card|:root\b|^html|^body$|\.signin11\b(?![-\w])|\.posc-logo|\.brand-mark|\.splash")
HEX = re.compile(r"#[0-9a-fA-F]{3,8}\b|\bwhite\b")

def rgb(tok):
    if tok == 'white': return (255, 255, 255)
    h = tok[1:]
    if len(h) in (3, 4): h = ''.join(c * 2 for c in h[:3])
    h = h[:6]
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))

def hls(tok):
    r, g, b = (x / 255 for x in rgb(tok))
    return colorsys.rgb_to_hls(r, g, b)

def to_hex(h, l, s):
    r, g, b = colorsys.hls_to_rgb(h, l, s)
    return '#%02x%02x%02x' % (round(r * 255), round(g * 255), round(b * 255))

def map_bg(tok):
    h, l, s = hls(tok)
    if l >= 0.97 or (l >= 0.88 and s < 0.6): return 'var(--color-surface-2)' if l < 0.985 else 'var(--color-surface)'
    if l >= 0.82:   # a soft tint: the same hue, glowing softly on dark
        r, g, b = (round(x * 255) for x in colorsys.hls_to_rgb(h, 0.62, min(1, s + 0.2)))
        return f'rgba({r}, {g}, {b}, 0.16)'
    if l <= 0.22 and s >= 0.3 and 0.6 <= h <= 0.8:   # Nuskha navy as a fill: lift it so it shows on dark
        return '#3a3192'
    return None

def map_text(tok):
    h, l, s = hls(tok)
    if l <= 0.3 and (s < 0.35 or 0.5 <= h <= 0.85): return 'var(--color-text)'
    if l <= 0.45 and s < 0.25: return 'var(--color-text-2)'
    if l <= 0.6 and s < 0.25: return 'var(--color-text-muted)'
    if l <= 0.42:   # coloured text (red, amber, green): lighter so it reads on dark
        return to_hex(h, 0.72, min(1, s))
    return None

def map_border(tok):
    h, l, s = hls(tok)
    if l >= 0.8: return 'var(--color-border)'
    if l <= 0.22 and 0.6 <= h <= 0.8: return '#5a4fd0'
    return None

PROPS = {
    'background': map_bg, 'background-color': map_bg, 'background-image': map_bg,
    'color': map_text, 'fill': map_text, 'stroke': map_border,
    'border': map_border, 'border-color': map_border, 'border-top': map_border, 'border-bottom': map_border,
    'border-left': map_border, 'border-right': map_border, 'border-top-color': map_border, 'border-bottom-color': map_border,
    'border-inline-end': map_border, 'border-inline-start': map_border, 'outline': map_border, 'outline-color': map_border,
}

def strip_comments(css): return re.sub(r"/\*.*?\*/", "", css, flags=re.S)

def rules(css):
    """Yield (selector, body) for every rule, flattening @media blocks."""
    css = strip_comments(css)
    out, i, depth, start, stack = [], 0, 0, 0, []
    sel_start = 0
    for i, ch in enumerate(css):
        if ch == '{':
            stack.append((css[sel_start:i].strip(), i))
            sel_start = i + 1
        elif ch == '}':
            if not stack: continue
            sel, at = stack.pop()
            body = css[at + 1:i]
            if '{' not in body: out.append((sel, body))
            sel_start = i + 1
        elif ch == ';' and not stack:
            sel_start = i + 1
    return out

def is_gold(tok):
    h, l, s = hls(tok)
    return s > 0.5 and 0.3 < l < 0.8

lines = []
for f in FILES:
    for sel, body in rules(open(f, encoding='utf-8').read()):
        sel = ' '.join(sel.split())
        if not sel or sel.startswith('@'): continue
        parts = [p.strip() for p in sel.split(',')]
        parts = [p for p in parts if not SKIP_SEL.search(p)]
        if not parts: continue
        decls = [d.strip() for d in body.split(';') if ':' in d]
        props = {}
        for d in decls:
            k, v = d.split(':', 1); props[k.strip().lower()] = v.strip()
        bg = props.get('background', props.get('background-color', ''))
        bg_toks = HEX.findall(bg)
        strong_bg = any(is_gold(t) for t in bg_toks) or any(hls(t)[1] < 0.6 and hls(t)[2] > 0.4 and not (0.6 <= hls(t)[0] <= 0.8) for t in bg_toks)
        new = []
        for k, v in props.items():
            fn = PROPS.get(k)
            if not fn or 'var(' in v and not HEX.search(v): continue
            if k in ('color', 'fill') and strong_bg: continue   # text on gold/colour stays as it is
            hit = []
            def sub(m, fn=fn, hit=hit):
                r = fn(m.group(0))
                if r: hit.append(1); return r
                return m.group(0)
            nv = HEX.sub(sub, v)
            if hit:
                if '!important' in v and '!important' not in nv: nv += ' !important'
                new.append(f'{k}: {nv}')
        if new:
            sels = ', '.join(f":root[data-theme='dark'] {p}" for p in parts)
            lines.append(f"{sels} {{ {'; '.join(new)}; }}")

head = """/* Dark theme, generated (apps/pos/scripts/gen-dark.py, run from apps/pos/src): every hard-coded light colour in styles.css and
   office.css gets its dark version. White cards become dark surfaces, soft tints glow in the same hue,
   navy text becomes light, light borders become dark. theme-dark.css (loaded after) has the hand-made rules. */
"""
open('theme-dark-auto.css', 'w', encoding='utf-8', newline='\n').write(head + '\n'.join(lines) + '\n')
print(len(lines), 'rules')
