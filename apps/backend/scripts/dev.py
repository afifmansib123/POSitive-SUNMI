#!/usr/bin/env python3
"""Small helpers for device checks against the development backend (shop DH01, the seeded owner).

  dev.py get /shifts/<id>            GET a path as the owner and print the answer
  dev.py methods                     make sure the shop has a transfer, a printed-QR and a card method
  dev.py credit [poisha]             make sure the shop has a store credit method and the customer Amina Begum
                                     (01712345678); with a figure, bring her store credit to exactly that
  dev.py price <barcode> <poisha>    change the price of what the barcode names, as the back office's page does
  dev.py terminals                   each terminal of the shop as the Devices page is given it (chapter 41)
  dev.py signout <serial>            sign that terminal out, as the Devices page does
  dev.py closeshift <serial>         close the shift open on that terminal, as its manager would, counting 0
                                     (a check that opened a shift on a device closes it here: on the device it prints)
  dev.py picture <use> <file>        add a picture of the shop (logo, receipt, display_idle, display_payment) from a file
  dev.py pictures [clear]            the shop's pictures; with "clear", remove them all (templates let go of them first)
  dev.py template <doc> <58|80> '<json>' | system
                                     save the shop's template (only what the JSON names is changed), or go back to the system's
  dev.py station <serial> '<rules json>' | none
                                     make the station "Check" with these rules and give it to that terminal, or take it away
  dev.py paper <serial>              what that terminal is answered by GET /paper/current
  dev.py t2 list                     as the shop's second terminal: what is parked
  dev.py t2 hold "<name>" [stranger] park a basket there (with an item unknown to the first terminal)
  dev.py t2 take "<name>"            take a parked basket there

Python's own library only. Kept in the repository since chapter 22; it used to be rewritten in
/tmp after every restart of the Mac.
"""
import datetime, json, subprocess, sys, urllib.error, urllib.request, uuid

B = 'http://localhost:3000/v1'
def call(method, path, body=None, headers={}):
    req = urllib.request.Request(B + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers={'content-type': 'application/json', **headers})
    try: return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e: return json.load(e)
def items(r): return r['data']['items'] if isinstance(r['data'], dict) and 'items' in r['data'] else r['data']
now = lambda: datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00', 'Z')

s = call('POST', '/auth/sign-in', {'login': 'owner@positive.test', 'password': 'owner-password'})['data']
shop = [x for x in s['shops'] if x['code'] == 'DH01'][0]
h = {'authorization': 'Bearer ' + s['token'], 'x-shop-id': shop['id'], 'x-device-type': 'web'}
cmd = sys.argv[1] if len(sys.argv) > 1 else 'help'

if cmd == 'get':
    print(json.dumps(call('GET', sys.argv[2], headers=h), ensure_ascii=False))
elif cmd == 'price':
    # chapter 41: one price changed, by the request the product's page sends (PATCH /variants/:id)
    rows = items(call('GET', '/products?search=' + sys.argv[2], headers=h))
    v = [v for p in rows for v in call('GET', '/products/' + p['id'], headers=h)['data']['variants'] if any(b['code'] == sys.argv[2] for b in v['barcodes'])][0]
    r = call('PATCH', '/variants/' + v['id'], {'price': int(sys.argv[3]), 'version': v['version']}, h)
    # the answer is the whole product: read the variant back from it
    now_ = [x['price'] for x in r['data']['variants'] if x['id'] == v['id']][0] if r.get('ok') else r.get('error')
    print(json.dumps({'was': v['price'], 'now': now_}))
elif cmd == 'terminals':
    for t in call('GET', '/terminals/health', headers=h)['data']['terminals']:
        print(json.dumps({k: t[k] for k in ('code', 'serial', 'deviceType', 'appVersion', 'lastSeenAt', 'waiting', 'activated', 'alerts')} | {'errors': [e['message'] for e in t['errors']]}))
elif cmd == 'signout':
    t = [t for t in call('GET', '/terminals', headers=h)['data'] if t['serial'] == sys.argv[2]][0]
    print(json.dumps(call('DELETE', '/terminals/%s/activation' % t['id'], headers=h).get('data')))
elif cmd == 'closeshift':
    t = [t for t in call('GET', '/terminals', headers=h)['data'] if t['serial'] == sys.argv[2]][0]
    as_t = {**h, 'x-device-type': t['deviceType'], 'x-terminal-serial': t['serial']}
    pin = call('POST', '/pin/check', {'pin': '1111'}, {**as_t, 'idempotency-key': str(uuid.uuid4())})['data']
    as_t['x-employee-token'] = pin['employeeToken']
    shift = call('GET', '/shifts/current', headers=as_t)['data']
    if not shift: print('no shift is open on', t['code'])
    else:
        r = call('PUT', '/shifts/%s/close' % shift['id'], {'employeeId': pin['employee']['id'], 'offline': False, 'closedAt': now(), 'countedCash': 0}, as_t)
        print(json.dumps({'terminal': t['code'], 'closed': r.get('ok'), 'error': r.get('error'), 'difference': (r.get('data') or {}).get('difference')}))
elif cmd == 'methods':
    have = {m['name'] for m in items(call('GET', '/payment-methods', headers=h))}
    for m in [
        {'name': 'Bank transfer', 'nameBn': 'ব্যাংক ট্রান্সফার', 'type': 'record', 'feeRate': 0, 'requiresReference': True, 'sortOrder': 2},
        {'name': 'bKash (printed QR)', 'nameBn': 'বিকাশ (ছাপা কিউআর)', 'type': 'record', 'feeRate': 150, 'requiresReference': True, 'sortOrder': 3},
        {'name': 'City Bank card', 'nameBn': 'সিটি ব্যাংক কার্ড', 'type': 'card_manual', 'feeRate': 180, 'sortOrder': 4},
    ]:
        if m['name'] not in have:
            r = call('POST', '/payment-methods', m, {**h, 'idempotency-key': str(uuid.uuid4())})
            print(m['name'], r.get('error') or 'added')
    print([(m['name'], m['type'], m['feeRate']) for m in items(call('GET', '/payment-methods', headers=h))])
elif cmd == 'handheld':
    # the development shop's handheld terminal (chapter 32): made once, found afterwards
    serial = sys.argv[2] if len(sys.argv) > 2 else 'TEST-V2S-0003'
    have = [t for t in call('GET', '/terminals', headers=h)['data'] if t['serial'] == serial]
    t = have[0] if have else call('POST', '/terminals', {'serial': serial, 'name': 'Handheld', 'deviceType': 'handheld'}, {**h, 'idempotency-key': str(uuid.uuid4())})['data']
    print(json.dumps({k: t[k] for k in ('serial', 'code', 'name', 'deviceType')}))
elif cmd == 'credit':
    # chapter 36: what a check of store credit at the till needs to find at the backend
    post = lambda path, body: call('POST', path, body, {**h, 'idempotency-key': str(uuid.uuid4())})
    if not [m for m in items(call('GET', '/payment-methods', headers=h)) if m['type'] == 'store_credit']:
        print('method:', post('/payment-methods', {'type': 'store_credit', 'name': 'Store credit', 'nameBn': 'স্টোর ক্রেডিট', 'feeRate': 0}).get('error') or 'added')
    found = [c for c in items(call('GET', '/customers?q=01712345678', headers=h)) if c['phone'] == '01712345678']
    c = found[0] if found else post('/customers', {'name': 'Amina Begum', 'phone': '01712345678'})['data']
    if len(sys.argv) > 2 and int(sys.argv[2]) != c['creditBalance']:
        r = post('/customers/%s/credit' % c['id'], {'amount': int(sys.argv[2]) - c['creditBalance'], 'reason': 'Set for a check on a device'})
        c['creditBalance'] = r['data']['balance'] if r.get('ok') else r.get('error')
    print(json.dumps({k: c[k] for k in ('id', 'code', 'name', 'phone', 'creditBalance')}))
elif cmd == 'picture':
    # chapter 29: the file's own bytes, under an id made here, as the Pictures page sends them
    import os
    data = open(sys.argv[3], 'rb').read()
    req = urllib.request.Request(B + '/pictures/%s?use=%s&name=%s' % (uuid.uuid4(), sys.argv[2], os.path.basename(sys.argv[3])), method='PUT', data=data, headers={**h, 'content-type': 'application/octet-stream'})
    try: r = json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e: r = json.load(e)
    print(json.dumps({k: r['data'][k] for k in ('id', 'use', 'name', 'contentType', 'width', 'height', 'bytes')} if r.get('ok') else r))
elif cmd == 'pictures':
    if len(sys.argv) > 2 and sys.argv[2] == 'clear':
        for t in call('GET', '/receipt-templates', headers=h)['data']:
            if t['own']: call('DELETE', '/receipt-templates/%s/%s' % (t['document'], t['paper']), headers=h)
        for p in call('GET', '/pictures', headers=h)['data']: call('DELETE', '/pictures/' + p['id'], headers=h)
    for p in call('GET', '/pictures', headers=h)['data']:
        print(json.dumps({k: p[k] for k in ('id', 'use', 'name', 'width', 'height', 'bytes', 'sortOrder')}))
elif cmd == 'template':
    doc, paper = sys.argv[2], sys.argv[3]
    if sys.argv[4] == 'system':
        r = call('DELETE', '/receipt-templates/%s/%s' % (doc, paper), headers=h)
    else:
        t = [t for t in call('GET', '/receipt-templates', headers=h)['data'] if t['document'] == doc and str(t['paper']) == paper][0]
        body = {k: t[k] for k in ('logo', 'header', 'footer', 'hidden', 'footPictureId', 'footQr', 'version')} | json.loads(sys.argv[4])
        r = call('PUT', '/receipt-templates/%s/%s' % (doc, paper), body, h)
    print(json.dumps({k: r['data'][k] for k in ('document', 'paper', 'own', 'version', 'logo', 'header', 'footer', 'hidden', 'footPictureId', 'footQr')} if r.get('ok') else r, ensure_ascii=False))
elif cmd == 'station':
    t = [t for t in call('GET', '/terminals', headers=h)['data'] if t['serial'] == sys.argv[2]][0]
    old = [x for x in call('GET', '/receipt-stations', headers=h)['data'] if x['name'] == 'Check']
    if sys.argv[3] == 'none':
        r = call('PATCH', '/terminals/' + t['id'], {'stationId': None, 'version': t['version']}, h)
        for x in old: call('DELETE', '/receipt-stations/' + x['id'], headers=h)
        print(json.dumps({'terminal': t['code'], 'stationId': r['data']['stationId'] if r.get('ok') else r}))
    else:
        sid = old[0]['id'] if old else str(uuid.uuid4())
        st = call('PUT', '/receipt-stations/' + sid, {'name': 'Check', 'rules': json.loads(sys.argv[3]), 'version': old[0]['version'] if old else 0}, h)
        r = call('PATCH', '/terminals/' + t['id'], {'stationId': sid, 'version': t['version']}, h) if t.get('stationId') != sid else {'ok': True, 'data': t}
        print(json.dumps({'terminal': t['code'], 'station': st['data']['name'] if st.get('ok') else st, 'rules': st.get('data', {}).get('rules'), 'given': r.get('ok')}))
elif cmd == 'paper':
    t = [t for t in call('GET', '/terminals', headers=h)['data'] if t['serial'] == sys.argv[2]][0]
    r = call('GET', '/paper/current', headers={**h, 'x-device-type': t['deviceType'], 'x-terminal-serial': t['serial']})
    print(json.dumps(r.get('data', r), ensure_ascii=False))
elif cmd == 't2':
    if not [t for t in items(call('GET', '/terminals', headers=h)) if t['serial'] == 'TEST-V3-0002']:
        call('POST', '/terminals', {'serial': 'TEST-V3-0002', 'name': 'Handheld two', 'deviceType': 'handheld'}, {**h, 'idempotency-key': str(uuid.uuid4())})
    t2 = {**h, 'x-device-type': 'handheld', 'x-terminal-serial': 'TEST-V3-0002'}
    emp = [e for e in items(call('GET', '/employees', headers=h)) if e['staffNo'] == '00003'][0]['id']
    waiting = lambda: call('GET', '/held-sales', headers=t2)['data']
    if sys.argv[2] == 'list':
        print([(x['name'], x['terminalCode'], x['lines'], x['total']) for x in waiting()])
    elif sys.argv[2] == 'take':
        x = [x for x in waiting() if x['name'] == sys.argv[3]]
        r = call('PUT', '/held-sales/%s/take' % x[0]['id'], {'employeeId': emp, 'takenAt': now()}, t2) if x else {'error': 'not in the list'}
        print(r.get('error') or 'taken: %d lines' % len(r['data']['basket']['cart']['lines']))
    elif sys.argv[2] == 'hold':
        rice = subprocess.run(['docker', 'exec', 'positive-sunmi-postgres-1', 'psql', '-U', 'positive', '-d', 'positive_dev', '-tAc', "select variant_id from barcodes where code='8940110000014' limit 1"], capture_output=True, text=True).stdout.strip()
        lines = [{'id': 'L1', 'variantId': rice, 'quantity': 2000}, {'id': 'L2', 'quantity': 1000, 'open': {'name': 'Carry bag', 'price': 500}}]
        if len(sys.argv) > 4: lines.append({'id': 'L3', 'variantId': str(uuid.uuid4()), 'quantity': 1000})
        r = call('PUT', '/held-sales/%s' % uuid.uuid4(), {'employeeId': emp, 'name': sys.argv[3], 'heldAt': now(), 'total': 2500, 'cart': {'at': now(), 'lines': lines}}, t2)
        print(r.get('error') or 'held at the second terminal')
else:
    print(__doc__)
