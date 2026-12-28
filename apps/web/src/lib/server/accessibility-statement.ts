/**
 * The link to the instance's own accessibility statement, if its operator set one (ADR-0011 §9;
 * ADR-0021 §5; .env.example).
 */
export const accessibilityStatement = () => process.env.ACCESSIBILITY_URL || null;
