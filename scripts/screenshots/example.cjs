// The repository in the screenshots: a small web shop, with a branch that adds discounts.

const cart = `import { Item } from './item';

export class Cart {
  private items: Item[] = [];

  add(item: Item): void {
    this.items.push(item);
  }

  total(): number {
    return this.items.reduce((sum, item) => sum + item.price, 0);
  }
}
`;

const cartWithDiscount = `import { applyDiscount } from './discount';
import { Item } from './item';

export class Cart {
  private items: Item[] = [];
  private discount = 0;

  add(item: Item): void {
    this.items.push(item);
  }

  setDiscount(percentage: number): void {
    this.discount = percentage;
  }

  total(): number {
    const sum = this.items.reduce((sum, item) => sum + item.price, 0);
    return applyDiscount(sum, this.discount);
  }
}
`;

const shipping = `export function shippingCost(total: number): number {
  return total > 50 ? 0 : 5;
}
`;

const viewConfig = `{
  "groups": [
    { "name": "Specs", "include": ["specs/**"] },
    { "name": "Business logic", "include": ["src/**"], "exclude": ["**/generated/**"] },
    { "name": "Generated code", "include": ["**/generated/**"], "collapsed": true }
  ]
}
`;

/** Fills a new repository, and returns its folder. */
function createExample(repository) {
  repository.write('.review-git-changes/views/By impact.jsonc', viewConfig);
  repository.write('README.md', '# Shop\n\nA small web shop.\n');
  repository.write('specs/discounts.md', '# Discounts\n');
  repository.write('src/cart/cart.ts', cart);
  repository.write('src/cart/item.ts', 'export interface Item {\n  name: string;\n  price: number;\n}\n');
  repository.write('src/checkout/shipping.ts', shipping);
  repository.write('src/generated/api.ts', lines(5));
  repository.commitAll('Add the shop');

  repository.git('switch', '--create', 'feature/discounts');
  repository.write('README.md', '# Shop\n\nA small web shop, with discounts.\n');
  repository.write('specs/discounts.md', `# Discounts

A discount is a percentage of the total of the cart.

- It is between 0 and 100.
- It does not apply to shipping.
`);
  repository.write('src/cart/cart.ts', cartWithDiscount);
  repository.write('src/cart/discount.ts', `export function applyDiscount(sum: number, percentage: number): number {
  return sum * (1 - percentage / 100);
}
`);
  repository.write('src/generated/api.ts', lines(45));
  repository.commitAll('Add discounts');

  // A local change.
  repository.write('src/checkout/shipping.ts', shipping.replace('50', '100'));
  return repository.root;
}

function lines(count) {
  return Array.from({ length: count }, (_, index) => `export type Type${index + 1} = string;\n`).join('');
}

module.exports = { createExample };
