/**
 * WebAuthn's options and answers to and from the JSON the server sends and reads. The browser does
 * it where it can (PRIN-4): Safari from iOS 18.4, Firefox from 119. We support iOS from 16.4
 * (ADR-0011 §2), so elsewhere this does the same: every value that is bytes is base64url in JSON,
 * and the rest is as it is.
 */

/** The bytes that `text`, in base64url, stands for. */
export function bytesOf(text: string) {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/** `bytes` in base64url, without padding. */
export function base64urlOf(bytes: ArrayBuffer) {
  // One by one: a call with every byte as an argument could be too long for the browser.
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** Passkeys the options name, as the browser takes them. */
const passkeysOf = (list: PublicKeyCredentialDescriptorJSON[] = []) =>
  list.map(({ id, transports, type }) => ({
    id: bytesOf(id),
    type: type as PublicKeyCredentialType,
    ...(transports && { transports: transports as AuthenticatorTransport[] }),
  }));

/** The server's options to make a passkey, as the browser takes them. */
export function creationOptionsOf(
  json: PublicKeyCredentialCreationOptionsJSON,
): PublicKeyCredentialCreationOptions {
  if (typeof PublicKeyCredential.parseCreationOptionsFromJSON === 'function') {
    return PublicKeyCredential.parseCreationOptionsFromJSON(json);
  }
  return {
    ...(json as unknown as PublicKeyCredentialCreationOptions),
    challenge: bytesOf(json.challenge),
    user: { ...json.user, id: bytesOf(json.user.id) },
    excludeCredentials: passkeysOf(json.excludeCredentials),
  };
}

/** The server's options to use a passkey, as the browser takes them. */
export function requestOptionsOf(
  json: PublicKeyCredentialRequestOptionsJSON,
): PublicKeyCredentialRequestOptions {
  if (typeof PublicKeyCredential.parseRequestOptionsFromJSON === 'function') {
    return PublicKeyCredential.parseRequestOptionsFromJSON(json);
  }
  return {
    ...(json as unknown as PublicKeyCredentialRequestOptions),
    challenge: bytesOf(json.challenge),
    allowCredentials: passkeysOf(json.allowCredentials),
  };
}

/** What `credential`, a passkey just made or used, answers, as the server reads it. */
export function answerOf(credential: PublicKeyCredential): unknown {
  if (typeof credential.toJSON === 'function') return credential.toJSON();
  const { id, rawId, type, authenticatorAttachment, response } = credential;
  return {
    id,
    rawId: base64urlOf(rawId),
    type,
    // Left out where the browser doesn't say, as in its own JSON.
    ...(authenticatorAttachment && { authenticatorAttachment }),
    clientExtensionResults: credential.getClientExtensionResults(),
    response:
      response instanceof AuthenticatorAttestationResponse
        ? madeOf(response)
        : usedOf(response as AuthenticatorAssertionResponse),
  };
}

const madeOf = (response: AuthenticatorAttestationResponse) => ({
  clientDataJSON: base64urlOf(response.clientDataJSON),
  attestationObject: base64urlOf(response.attestationObject),
  // How the passkey can be reached, which the server keeps. Firefox before 119 can't tell.
  transports: typeof response.getTransports === 'function' ? response.getTransports() : [],
});

const usedOf = ({
  clientDataJSON,
  authenticatorData,
  signature,
  userHandle,
}: AuthenticatorAssertionResponse) => ({
  clientDataJSON: base64urlOf(clientDataJSON),
  authenticatorData: base64urlOf(authenticatorData),
  signature: base64urlOf(signature),
  ...(userHandle && { userHandle: base64urlOf(userHandle) }),
});
