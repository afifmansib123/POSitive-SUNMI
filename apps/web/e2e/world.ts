import { type APIRequestContext, test as base, expect, type Page, request } from '@playwright/test';
import { randomUUID } from 'node:crypto';

// What a check needs before it opens the browser: an account, a shop, some products. They are
// made through the backend's own API, as a person's earlier work would have left them; what the
// check is ABOUT is then done in the browser, through the page's own controls.
export const BACKEND = 'http://localhost:3100/v1';
export const PASSWORD = 'password-1';

let made = 0;
const stamp = Date.now().toString(36).slice(-5).toUpperCase();
export const unique = (what: string) => `${what}-${stamp}-${++made}`;

export class World {
  shopId = '';
  shopCode = '';
  private constructor(private readonly api: APIRequestContext, readonly email: string, private readonly token: string) {}

  // A new account, signed up as an owner would.
  static async owner(): Promise<World> {
    const api = await request.newContext();
    const email = `${unique('owner')}@browser.test`.toLowerCase();
    const res = await api.post(`${BACKEND}/auth/sign-up`, { data: { name: 'Browser Owner', email, password: PASSWORD } });
    expect(res.status(), await res.text()).toBe(201);
    return new World(api, email, (await res.json()).data.token);
  }

  // A shop of this account; later calls are made for the shop made last, or the one given.
  async shop(name = 'Corner Shop', nameBn?: string) {
    const code = `B${stamp}${(++made).toString(36).toUpperCase()}`.slice(0, 8);
    const shop = await this.call<{ id: string; code: string }>('POST', '/shops', { code, name, ...(nameBn ? { nameBn } : {}) }, null);
    this.shopId = shop.id;
    this.shopCode = shop.code;
    return shop;
  }

  // `as`: the call is made as a terminal of the shop would make it (its serial number, and the
  // token of whoever typed a PIN there): the way sales, shifts and refunds reach the backend.
  async call<T = any>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, data?: unknown, shopId: string | null = this.shopId, as?: { serial: string; employeeToken?: string }): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.token}`, 'X-Device-Type': as ? 'counter' : 'web' };
    if (shopId) headers['X-Shop-Id'] = shopId;
    if (as) headers['X-Terminal-Serial'] = as.serial;
    if (as?.employeeToken) headers['X-Employee-Token'] = as.employeeToken;
    if (method === 'POST') headers['Idempotency-Key'] = randomUUID();
    const res = await this.api.fetch(`${BACKEND}${path}`, { method, headers, data });
    const body = await res.json();
    expect(body.ok, `${method} ${path}: ${JSON.stringify(body).slice(0, 300)}`).toBe(true);
    return body.data as T;
  }

  // A picture of the shop, sent as the page sends it: the file's own bytes under an id made here.
  async picture(use: string, name: string, bytes: Buffer, id: string = randomUUID()) {
    const res = await this.api.fetch(`${BACKEND}/pictures/${id}?use=${use}&name=${encodeURIComponent(name)}`, { method: 'PUT', headers: { Authorization: `Bearer ${this.token}`, 'X-Device-Type': 'web', 'X-Shop-Id': this.shopId, 'Content-Type': 'application/octet-stream' }, data: bytes });
    const body = await res.json();
    expect(body.ok, `PUT /pictures: ${JSON.stringify(body).slice(0, 300)}`).toBe(true);
    return body.data as { id: string; name: string; use: string; width: number; height: number; bytes: number; sortOrder: number; version: number };
  }

  categories = () => this.call<{ id: string; name: string }[]>('GET', '/categories');
  units = () => this.call<{ id: string; symbol: string }[]>('GET', '/units');
  category = (name: string, nameBn?: string) => this.call<{ id: string }>('POST', '/categories', { name, ...(nameBn ? { nameBn } : {}) });
  // Rows of an import: the quick way to give a shop products.
  rows = (rows: Record<string, string>[]) => this.call('POST', '/products/import', { rows: rows.map((r, i) => ({ row: i + 2, ...r })) });
  find = async (search: string) => (await this.call<{ items: any[] }>('GET', `/products?stock=true&search=${encodeURIComponent(search)}`)).items;
  total = async () => (await this.call<{ total: number }>('GET', '/products?pageSize=1')).total;

  // An employee who can sign in to the back office with the given role (cashier, stock_keeper, shop_manager...).
  async employee(name: string, role: string, pin: string) {
    const roles = await this.call<{ id: string; key: string }[]>('GET', '/roles');
    const email = `${unique('staff')}@browser.test`.toLowerCase();
    await this.call('POST', '/employees', { name, pin, roleIds: [roles.find((r) => r.key === role)!.id], login: { email, password: PASSWORD } });
    return email;
  }
}

// Every check uses this `test`: besides what it asserts, it fails when the page itself reported
// an error (a script that threw, a page React could not match to what the server sent). A
// refusal of the backend is not such an error: the browser logs it as a resource that failed to
// load, and the checks read it from the page.
export const test = base.extend<{ noPageErrors: void }>({
  noPageErrors: [async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR_/.test(m.text())) errors.push(m.text()); });
    await use();
    expect(errors, 'errors in the page').toEqual([]);
  }, { auto: true }],
});

// Through the sign-in page, as a person does.
export async function signIn(page: Page, email: string, password = PASSWORD) {
  await page.goto('/sign-in');
  await page.getByTestId('login').fill(email);
  await page.getByTestId('password').fill(password);
  await page.getByTestId('sign-in').click();
  await page.waitForURL(/\/(products|shops)/);
}

// A page must never be wider than the screen it is on (WS-005: the phone layout).
export async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}
