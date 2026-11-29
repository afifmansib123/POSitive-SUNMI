import { Injectable } from '@nestjs/common';
import { and, eq, gt, inArray, isNull, lte, or } from 'drizzle-orm';
import {
  buildPriceData, type Cart, checkDiscountLimits, comparePricing, type DiscountLimits, priceCart, PricingError, type PricingResult,
} from '@positive/pricing';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { categories } from '../../catalogue/category/schemas/category.schema.js';
import { barcodes, products, variants } from '../../catalogue/product/schemas/product.schema.js';
import { PinService } from '../../identity/pin/pin.service.js';
import { SettingsService } from '../../platform/settings/settings.service.js';
import { promotionItems, promotions } from '../promotion/schemas/promotion.schema.js';
import { vatItems } from '../vat-item/schemas/vat-item.schema.js';
import type { CheckDto } from './pricing.dto.js';

// A terminal whose clock is more than this far from ours may not price online:
// a wrong clock would start promotions early or keep them running after they ended.
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const NO_LIMITS: DiscountLimits = { itemPercent: null, itemAmount: null, orderPercent: null, orderAmount: null };

@Injectable()
export class PricingService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly settings: SettingsService,
    private readonly pins: PinService,
  ) {}

  // Price a cart with the prices the shop has NOW.
  //
  // The backend does not have its own pricing rules. It loads the rows the cart touches, hands
  // them to buildPriceData and priceCart - the same two functions the terminal runs - and so
  // can only disagree with a terminal when the terminal's DATA is old.
  // Later chapters (sales, refunds) call this too; that is why it takes no request.
  async price(shopId: string, cart: Cart): Promise<PricingResult> {
    const variantIds = [...new Set(cart.lines.flatMap((l) => (l.variantId ? [l.variantId] : [])))];
    const barcodeIds = [...new Set(cart.lines.flatMap((l) => (l.packBarcodeId ? [l.packBarcodeId] : [])))];
    const at = new Date(cart.at);
    const all = await this.settings.all(shopId);
    const setting = (key: string) => all.find((s) => s.key === key)!.value;

    // One snapshot: a price change saved while we read cannot give us half old, half new rows.
    const rows = await this.db.transaction(
      async (tx) => {
        const v = variantIds.length ? await tx.select().from(variants).where(and(eq(variants.shopId, shopId), inArray(variants.id, variantIds))) : [];
        const productIds = [...new Set(v.map((x) => x.productId))];
        const p = productIds.length ? await tx.select().from(products).where(inArray(products.id, productIds)) : [];
        const categoryIds = [...new Set(p.map((x) => x.categoryId))];
        const c = categoryIds.length ? await tx.select().from(categories).where(inArray(categories.id, categoryIds)) : [];
        const b = barcodeIds.length ? await tx.select().from(barcodes).where(and(eq(barcodes.shopId, shopId), inArray(barcodes.id, barcodeIds))) : [];
        const vat = await tx.select().from(vatItems).where(eq(vatItems.shopId, shopId));
        // Only the promotions running at the moment of the sale ...
        const promos = await tx.select().from(promotions).where(and(
          eq(promotions.shopId, shopId), isNull(promotions.deletedAt), lte(promotions.startsAt, at), or(isNull(promotions.endsAt), gt(promotions.endsAt, at)),
        ));
        // ... and of their items only those that name something in this cart.
        const touches = [
          variantIds.length ? inArray(promotionItems.variantId, variantIds) : undefined,
          productIds.length ? inArray(promotionItems.productId, productIds) : undefined,
          categoryIds.length ? inArray(promotionItems.categoryId, categoryIds) : undefined,
        ].filter((x) => x !== undefined);
        const items = promos.length && touches.length
          ? await tx.select().from(promotionItems).where(and(inArray(promotionItems.promotionId, promos.map((x) => x.id)), isNull(promotionItems.deletedAt), or(...touches)))
          : [];
        return { vatItems: vat, categories: c, products: p, variants: v, barcodes: b, promotions: promos, promotionItems: items };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );

    const data = buildPriceData(rows, {
      regime: setting('tax.regime') as 'standard' | 'trading_stage',
      pricesIncludeVat: setting('tax.prices_include_vat') as boolean,
    });
    try {
      return priceCart(cart, data);
    } catch (e) {
      if (e instanceof PricingError) throw new AppError('VALIDATION', [{ path: 'cart', message: e.message }]);
      throw e;
    }
  }

  // The question a terminal asks before it takes payment: "is what I computed still right?"
  async check(ctx: RequestContext, dto: CheckDto) {
    if (Math.abs(Date.parse(dto.cart.at) - Date.now()) > MAX_CLOCK_SKEW_MS) throw new AppError('PRICING_CLOCK_SKEW', { serverTime: new Date().toISOString() });
    const cart = dto.cart as Cart;
    const result = await this.price(ctx.shopId!, cart);
    const differences = dto.submitted ? comparePricing(dto.submitted as PricingResult, result) : [];
    // The limits of the employee who is acting. No employee (the owner in the back office): no limits.
    const limits = ctx.employeeId ? (await this.pins.grants(ctx.employeeId)).discountLimits : NO_LIMITS;
    return {
      // matches: the terminal may take payment for exactly the totals it showed.
      matches: differences.length === 0 && result.problems.length === 0,
      result,
      differences,
      // Discounts above the cashier's limits. The sale then needs a manager's PIN (DISCOUNT_OVER_LIMIT).
      overLimit: checkDiscountLimits(cart, result, limits),
    };
  }
}
