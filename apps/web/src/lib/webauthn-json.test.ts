import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  answerOf,
  base64urlOf,
  bytesOf,
  creationOptionsOf,
  requestOptionsOf,
} from './webauthn-json';

const bytes = (...values: number[]) => Uint8Array.from(values);
// Bytes whose base64 has both characters that base64url writes otherwise, and padding.
const odd = bytes(251, 239, 255, 254);
const oddText = '--___g';

/** An authenticator's answer when a passkey is made, as the browser gives it. */
class AttestationResponse {
  clientDataJSON = bytes(1).buffer;
  attestationObject = odd.buffer;
  getTransports?: () => string[] = () => ['internal', 'hybrid'];
}

const credential = (response: object, rest: object = {}) =>
  ({
    id: oddText,
    rawId: odd.buffer,
    type: 'public-key',
    authenticatorAttachment: 'platform',
    getClientExtensionResults: () => ({ credProps: { rk: true } }),
    response,
    ...rest,
  }) as unknown as PublicKeyCredential;

beforeEach(() => {
  // A browser with WebAuthn but without its JSON form.
  vi.stubGlobal('PublicKeyCredential', {});
  vi.stubGlobal('AuthenticatorAttestationResponse', AttestationResponse);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('bytes in base64url', () => {
  it('goes both ways, with the characters and padding base64url leaves out', () => {
    expect(base64urlOf(odd.buffer)).toBe(oddText);
    expect(bytesOf(oddText)).toEqual(odd);
  });

  it('is Node’s own for every length and byte', () => {
    for (let length = 0; length < 300; length += 1) {
      const some = Uint8Array.from({ length }, (_, index) => (index * 7 + length) % 256);
      const text = Buffer.from(some).toString('base64url');
      expect(base64urlOf(some.buffer)).toBe(text);
      expect(bytesOf(text)).toEqual(some);
    }
  });
});

describe('options from the server', () => {
  const creation = {
    challenge: oddText,
    rp: { id: 'householdr.example.org', name: 'Householdr' },
    user: { id: 'AQI', name: 'robin@example.org', displayName: 'Robin' },
    pubKeyCredParams: [{ alg: -7, type: 'public-key' }],
    timeout: 60_000,
    attestation: 'none',
    excludeCredentials: [
      { id: 'Aw', type: 'public-key', transports: ['internal'] },
      { id: 'BA', type: 'public-key' },
    ],
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    extensions: { credProps: true },
  } as const;
  const request = {
    challenge: oddText,
    rpId: 'householdr.example.org',
    timeout: 60_000,
    userVerification: 'required',
    allowCredentials: [{ id: 'Aw', type: 'public-key', transports: ['hybrid'] }],
  } as const;

  it('to make a passkey have their bytes, and all else as it was', () => {
    expect(
      creationOptionsOf(creation as unknown as PublicKeyCredentialCreationOptionsJSON),
    ).toEqual({
      ...creation,
      challenge: odd,
      user: { ...creation.user, id: bytes(1, 2) },
      excludeCredentials: [
        { id: bytes(3), type: 'public-key', transports: ['internal'] },
        { id: bytes(4), type: 'public-key' },
      ],
    });
  });

  it('to use a passkey have their bytes, and all else as it was', () => {
    expect(requestOptionsOf(request as unknown as PublicKeyCredentialRequestOptionsJSON)).toEqual({
      ...request,
      challenge: odd,
      allowCredentials: [{ id: bytes(3), type: 'public-key', transports: ['hybrid'] }],
    });
  });

  it('may name no passkeys', () => {
    expect(requestOptionsOf({ challenge: oddText })).toEqual({
      challenge: odd,
      allowCredentials: [],
    });
  });

  it('go through the browser’s own where it has them', () => {
    const parsed = { challenge: odd };
    vi.stubGlobal('PublicKeyCredential', {
      parseCreationOptionsFromJSON: vi.fn(() => parsed),
      parseRequestOptionsFromJSON: vi.fn(() => parsed),
    });
    expect(creationOptionsOf(creation as unknown as PublicKeyCredentialCreationOptionsJSON)).toBe(
      parsed,
    );
    expect(requestOptionsOf({ challenge: oddText })).toBe(parsed);
  });
});

describe('the answer to the server', () => {
  it('has a new passkey, with how it can be reached', () => {
    expect(answerOf(credential(new AttestationResponse()))).toEqual({
      id: oddText,
      rawId: oddText,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: { credProps: { rk: true } },
      response: {
        clientDataJSON: 'AQ',
        attestationObject: oddText,
        transports: ['internal', 'hybrid'],
      },
    });
  });

  it('has no ways to reach a new passkey where the browser can’t tell', () => {
    const response = new AttestationResponse();
    delete response.getTransports;
    Object.defineProperty(response, 'getTransports', { value: undefined });
    expect(answerOf(credential(response))).toMatchObject({ response: { transports: [] } });
  });

  const used = {
    clientDataJSON: bytes(1).buffer,
    authenticatorData: bytes(2).buffer,
    signature: odd.buffer,
  };
  const usedText = { clientDataJSON: 'AQ', authenticatorData: 'Ag', signature: oddText };

  it('has the signature of a passkey used, and whose it is', () => {
    expect(answerOf(credential({ ...used, userHandle: bytes(3).buffer }))).toMatchObject({
      response: { ...usedText, userHandle: 'Aw' },
    });
  });

  it('leaves out what the browser doesn’t say, which the server wouldn’t take as null', () => {
    const answer = answerOf(
      credential({ ...used, userHandle: null }, { authenticatorAttachment: null }),
    ) as { response: object };
    expect(answer).not.toHaveProperty('authenticatorAttachment');
    expect(answer.response).toStrictEqual(usedText);
  });

  it('is the browser’s own where it has one', () => {
    const own = { id: 'own' };
    expect(answerOf(credential(used, { toJSON: () => own }))).toBe(own);
  });
});
