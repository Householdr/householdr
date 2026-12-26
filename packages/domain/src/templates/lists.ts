// The lists pages show, apart from the templates themselves: those hold times of day, made with
// `Temporal` as their module loads, which not every browser we support has (ADR-0008 §11, ADR-0011
// §2). A page that needs only these lists loads none of that.

/** What setup asks about the home, which pre-selects templates (ADR-0007 §2 step 3). */
export const homeFeatures = ['garden', 'pets', 'car', 'children', 'dishwasher'] as const;
export type HomeFeature = (typeof homeFeatures)[number];

/** The areas of the catalogue, which become a household's areas as it adds templates (§6). */
export const catalogueAreas = [
  'kitchen',
  'bathroom',
  'living-spaces',
  'bedrooms',
  'laundry',
  'waste',
  'outdoor',
  'pets',
  'admin',
] as const;
export type CatalogueArea = (typeof catalogueAreas)[number];
