/**
 * The link to the instance's own privacy policy, if its operator set one (ADR-0012 §9; ADR-0021 §5,
 * clarification; .env.example). Information only: nobody is asked to accept it.
 */
export const privacyPolicy = () => process.env.PRIVACY_URL || null;
