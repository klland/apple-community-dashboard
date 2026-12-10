"""Build a review-only TW snapshot from locally saved first-party HTML.
No network requests, credentials or personal data. Check terms before public redistribution.
"""
import argparse
from datetime import datetime
from zoneinfo import ZoneInfo
import html
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
APPLE = 'https://www.apple.com/tw/shop/trade-in'
PK = 'https://www.pk3c.com.tw/acquisitionitem/usedphone/'
JYES = 'https://www.jyes.com.tw'

def table_rows(path):
    markup = re.sub(r'<!--.*?-->', '', Path(path).read_text(encoding='utf-8'), flags=re.S)
    for match in re.finditer(r'<tr\b[^>]*>(.*?)</tr>', markup, re.I | re.S):
        yield [' '.join(html.unescape(re.sub('<[^>]*>', ' ', c)).split())
               for c in re.findall(r'<t[dh]\b[^>]*>(.*?)</t[dh]>', match[1], re.I | re.S)]

def iphone_id(name):
    key = ' '.join(name.strip().lower().split())
    if key in ('iphone air', 'iphone 17 air'):
        return 'iphone-17-air'
    if key == 'iphone se 2020':
        return 'iphone-se-2'
    if key in ('iphone se 2022', 'iphone se3', 'iphone se 3'):
        return 'iphone-se-3'
    if re.fullmatch(r'iphone (?:\d+e?|duo|x[rs]?)(?: pro max| pro| plus| mini| max)?', key):
        return key.replace(' ', '-')
    return None

def capacity(text):
    m = re.fullmatch(r'(\d+)\s*(G|T)B?', text.strip().upper())
    return ''.join(m.groups()) if m else None

def amount(text):
    return int(text.replace(',', ''))

def main():
    p = argparse.ArgumentParser(description=__doc__)
    for opt in ('apple', 'pk3c', 'observed-at', 'output'):
        p.add_argument('--' + opt, required=True)
    p.add_argument('--miko16', type=Path)
    p.add_argument('--jyes-dir', type=Path)
    args = p.parse_args()
    observed_at = datetime.fromisoformat(args.observed_at)
    if observed_at.tzinfo is None or observed_at > datetime.now(observed_at.tzinfo):
        p.error('observed-at must be a non-future ISO-8601 timestamp with time zone')
    catalog = (ROOT / 'src/data/mockData.js').read_text()
    rows = {}

    def add(provider, kind, scope, key, variant, low, high, url, source_updated=None):
        index = (provider, kind, scope, key, variant)
        if low < 1 or high < low or high >= 200000:
            raise ValueError(f'Invalid price: {index}')
        row = dict(provider=provider, kind=kind, scope=scope, key=key, variant=variant,
                   low=low, high=high, currency='TWD', url=url, observedAt=observed_at.isoformat())
        if source_updated:
            row['sourceUpdatedAt'] = source_updated
        if index in rows and rows[index] != row:
            raise ValueError(f'Conflicting quotes: {index}')
        rows[index] = row

    for cells in table_rows(args.apple):
        if len(cells) != 2:
            continue
        name, quote = cells
        price = re.fullmatch(r'最高可達 NT\$([\d,]+)', quote)
        if price:
            key = iphone_id(name)
            n = amount(price[1])
            add('apple', 'trade_in_max', 'model' if key else 'family', key or name, None, n, n, APPLE)

    active = False
    key = None
    for cells in table_rows(args.pk3c):
        if cells == ['型號', '容量', '保固外']:
            active = True
            key = None
            continue
        if not active:
            continue
        if cells and re.search(r'samsung|htc|asus|oppo|sony|小米', cells[0], re.I):
            break
        if len(cells) == 3:
            model, storage, quote = cells
            key = iphone_id(model)
        elif len(cells) == 2:
            storage, quote = cells
            if not storage:
                key = None
        else:
            key = None
            continue
        variant = capacity(storage)
        bounds = re.fullmatch(r'([\d,]+)\s*[-~～–]\s*([\d,]+)', quote)
        if key and variant and bounds and f"id: '{key}'" in catalog:
            add('pk3c', 'cash_buyback_range', 'variant', key, variant,
                amount(bounds[1]), amount(bounds[2]), PK)

    if args.jyes_dir:
        for file in sorted(args.jyes_dir.glob('Apple-iPhone-*.html')):
            key = iphone_id(file.stem.removeprefix('Apple-').replace('-', ' '))
            if not key or f"id: '{key}'" not in catalog:
                continue
            count = len(rows)
            for cells in table_rows(file):
                if len(cells) != 2:
                    continue
                variant, price = capacity(cells[0]), re.fullmatch(r'\$([\d,]+)', cells[1])
                if variant and price:
                    n = amount(price[1])
                    add('jyes', 'cash_buyback_quote', 'variant', key, variant, n, n, f'{JYES}/recycle/{file.stem}')
            if len(rows) == count:
                raise ValueError(f'No recognized prices in {file.name}')
    if args.miko16:
        plain = ' '.join(html.unescape(re.sub('<[^>]*>', ' ', args.miko16.read_text())).split())
        posted = re.search(r'更新日期[：:]\s*(\d{4}/\d{1,2}/\d{1,2})', plain)
        if not posted:
            raise ValueError('Miko source has no update date')
        stamped = datetime.strptime(posted[1], '%Y/%m/%d').replace(tzinfo=ZoneInfo('Asia/Taipei'))
        if stamped > observed_at:
            raise ValueError('Miko quote date is newer than collection date')
        before = len(rows)
        for cells in table_rows(args.miko16):
            if len(cells) != 3:
                continue
            key, variant = iphone_id(cells[0]), capacity(cells[1])
            price = re.fullmatch(r'([\d,]+)', cells[2])
            if key and key.startswith('iphone-16') and f"id: '{key}'" in catalog and variant and price:
                n = amount(price[1])
                add('miko', 'cash_buyback_max', 'variant', key, variant, n, n,
                    'https://www.miko3c.com/recycle/High-Price-Purchase/apple/iPhone16/', stamped.isoformat())

        if len(rows) == before:
            raise ValueError('No recognizable Miko price rows')
    if not any(row['provider'] == 'apple' for row in rows.values()) or not any(row['provider'] == 'pk3c' for row in rows.values()):
        raise ValueError('A required source did not yield any recognizable rows')
    Path(args.output).write_text(json.dumps({'schema': 1, 'rows': list(rows.values())},
                                            ensure_ascii=False, indent=2) + '\n')
    print(f'{len(rows)} public quote observations (not sales).')

if __name__ == '__main__':
    main()
