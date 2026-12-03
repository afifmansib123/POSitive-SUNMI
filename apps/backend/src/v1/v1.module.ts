import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { env } from '../config/env.js';
import { AuthController } from './identity/auth/auth.controller.js';
import { AuthService } from './identity/auth/auth.service.js';
import { ContextGuard } from './identity/auth/context.guard.js';
import { PermissionGuard } from './identity/permission/permission.guard.js';
import { PinController } from './identity/pin/pin.controller.js';
import { PinService } from './identity/pin/pin.service.js';
import { RoleController } from './identity/role/role.controller.js';
import { RoleService } from './identity/role/role.service.js';
import { EmployeeController } from './organization/employee/employee.controller.js';
import { EmployeeService } from './organization/employee/employee.service.js';
import { ShopController } from './organization/shop/shop.controller.js';
import { ShopRepository } from './organization/shop/shop.repository.js';
import { ShopService } from './organization/shop/shop.service.js';
import { PaperController } from './organization/paper/paper.controller.js';
import { PaperService } from './organization/paper/paper.service.js';
import { PICTURE_STORE, pictureStore } from './organization/paper/picture-store.js';
import { PictureService } from './organization/paper/picture.service.js';
import { TerminalController } from './organization/terminal/terminal.controller.js';
import { TerminalService } from './organization/terminal/terminal.service.js';
import { AuditController } from './platform/audit/audit.controller.js';
import { AuditService } from './platform/audit/audit.service.js';
import { HealthController } from './platform/health/health.controller.js';
import { IdempotencyInterceptor } from './platform/idempotency/idempotency.interceptor.js';
import { PushController } from './platform/push/push.controller.js';
import { PushService } from './platform/push/push.service.js';
import { SettingsController } from './platform/settings/settings.controller.js';
import { SettingsService } from './platform/settings/settings.service.js';
import { CatalogueController } from './catalogue/catalogue.controller.js';
import { CatalogueWriter } from './catalogue/catalogue-writer.js';
import { CategoryService } from './catalogue/category/category.service.js';
import { ImportService } from './catalogue/import/import.service.js';
import { ProductService } from './catalogue/product/product.service.js';
import { CatalogueSyncService } from './catalogue/sync/catalogue-sync.service.js';
import { UnitService } from './catalogue/unit/unit.service.js';
import { PricingService } from './pricing/check/pricing.service.js';
import { PricingController } from './pricing/pricing.controller.js';
import { PromotionService } from './pricing/promotion/promotion.service.js';
import { VatItemService } from './pricing/vat-item/vat-item.service.js';
import { ActorService } from './sales/actor.js';
import { SaleService } from './sales/sale/sale.service.js';
import { SalesController } from './sales/sales.controller.js';
import { ShiftService } from './sales/shift/shift.service.js';
import { HeldSaleService } from './sales/held/held-sale.service.js';
import { PaymentMethodService } from './payments/method/payment-method.service.js';
import { PaymentsController } from './payments/payments.controller.js';
import { PAYMENT_PROVIDER } from './payments/provider/payment-provider.js';
import { ProviderPaymentService } from './payments/provider/provider-payment.service.js';
import { TestProvider } from './payments/provider/test-provider.js';
import { ReconciliationService } from './payments/reconciliation/reconciliation.service.js';
import { SalePaymentService } from './payments/sale-payment.service.js';
import { RefundService } from './sales/refund/refund.service.js';
import { RefundsController } from './sales/refund/refunds.controller.js';
import { VoidService } from './sales/refund/void.service.js';
import { PurchasingController } from './purchasing/purchasing.controller.js';
import { PurchasingService } from './purchasing/purchasing.service.js';
import { ReorderService } from './purchasing/reorder.service.js';
import { SupplierReturnService } from './purchasing/supplier-return.service.js';
import { StockDocumentService } from './stock/stock-document.service.js';
import { StockQueryService } from './stock/stock-query.service.js';
import { StockController } from './stock/stock.controller.js';
import { StockService } from './stock/stock.service.js';
import { TransferService } from './stock/transfer.service.js';
import { CustomerService } from './customers/customer.service.js';
import { CustomersController } from './customers/customers.controller.js';
import { StoreCreditService } from './customers/store-credit.service.js';
import { OwnerController } from './owner/owner.controller.js';
import { OwnerService } from './owner/owner.service.js';
import { SettlementService } from './owner/settlement.service.js';
import { CataloguePushService } from './owner/catalogue-push.service.js';
import { ReportService } from './reports/report.service.js';
import { ReportsController } from './reports/reports.controller.js';

@Module({
  imports: [JwtModule.register({ global: true, secret: env.JWT_SECRET })],
  controllers: [
    HealthController, PushController, AuthController, ShopController, TerminalController, PaperController,
    RoleController, EmployeeController, PinController, SettingsController, AuditController, CatalogueController, PricingController, SalesController, PaymentsController, RefundsController, StockController, PurchasingController, CustomersController, ReportsController, OwnerController,
  ],
  providers: [
    AuthService, ShopRepository, ShopService, TerminalService, RoleService, PaperService, PictureService,
    // Where pictures are kept: the bucket, or a folder (development without one, and tests).
    { provide: PICTURE_STORE, useFactory: pictureStore },
    EmployeeService, PinService, SettingsService, AuditService, PushService,
    CatalogueWriter, UnitService, CategoryService, ProductService, ImportService, CatalogueSyncService,
    VatItemService, PromotionService, PricingService,
    ActorService, ShiftService, SaleService, HeldSaleService, RefundService, VoidService,
    StockService, StockDocumentService, StockQueryService, TransferService, ReportService, PurchasingService, ReorderService, SupplierReturnService, CustomerService, StoreCreditService, OwnerService, CataloguePushService, SettlementService,
    PaymentMethodService, ProviderPaymentService, SalePaymentService, ReconciliationService,
    // The one place that decides which provider the backend talks to. A real provider is one more line here.
    { provide: PAYMENT_PROVIDER, useFactory: () => (env.PAYMENT_PROVIDER === 'test' ? new TestProvider() : null) },
    // Order matters: first find out who is calling, then check what they may do.
    { provide: APP_GUARD, useClass: ContextGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
  ],
})
export class V1Module {}
