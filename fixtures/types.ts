import tenants from '../tenants.json';

// Derived from tenants.json so adding a tenant is a one-file edit: the
// projects array in playwright.config.ts, this union, and the cell
// workflows all follow from that file.
export type TenantSlug = keyof typeof tenants;

export type TestOptions = {
  tenant: TenantSlug;
};
