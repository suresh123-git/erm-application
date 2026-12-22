import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { generate } from 'selfsigned';
import { SignedXml } from 'xml-crypto';

/** A tiny SAML identity provider for tests: a fresh key pair, and correctly signed assertions. */
export async function testIdp() {
  const pems = await generate([{ name: 'commonName', value: 'test-idp.example' }], { keySize: 2048, algorithm: 'sha256' });
  const entityId = 'https://test-idp.example/saml';
  return {
    entityId,
    cert: pems.cert,
    /** Reads the request ID from the SP's redirect to the IdP. */
    requestIdFrom(location: string): string {
      const xml = inflateRawSync(Buffer.from(new URL(location).searchParams.get('SAMLRequest')!, 'base64')).toString('utf8');
      return /ID="([^"]+)"/.exec(xml)![1]!;
    },
    response(opts: {
      inResponseTo: string;
      acs: string;
      audience: string;
      nameId: string;
      context?: string;
      attributes?: Record<string, string>;
      key?: string;
      assertionId?: string;
      notOnOrAfter?: Date;
    }): string {
      const now = new Date();
      const later = opts.notOnOrAfter ?? new Date(now.getTime() + 5 * 60_000);
      const aid = opts.assertionId ?? `_${randomUUID()}`;
      const attrs = Object.entries(opts.attributes ?? {})
        .map(([k, v]) => `<saml:Attribute Name="${k}"><saml:AttributeValue>${v}</saml:AttributeValue></saml:Attribute>`)
        .join('');
      const assertion =
        `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${aid}" Version="2.0" IssueInstant="${now.toISOString()}">` +
        `<saml:Issuer>${entityId}</saml:Issuer>` +
        `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${opts.nameId}</saml:NameID>` +
        `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${opts.inResponseTo}" NotOnOrAfter="${later.toISOString()}" Recipient="${opts.acs}"/></saml:SubjectConfirmation></saml:Subject>` +
        `<saml:Conditions NotBefore="${new Date(now.getTime() - 60_000).toISOString()}" NotOnOrAfter="${later.toISOString()}"><saml:AudienceRestriction><saml:Audience>${opts.audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
        `<saml:AuthnStatement AuthnInstant="${now.toISOString()}" SessionIndex="_s1"><saml:AuthnContext><saml:AuthnContextClassRef>${opts.context ?? 'urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport'}</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
        (attrs ? `<saml:AttributeStatement>${attrs}</saml:AttributeStatement>` : '') +
        `</saml:Assertion>`;
      const sig = new SignedXml({ privateKey: opts.key ?? pems.private, publicCert: pems.cert });
      sig.addReference({
        xpath: "//*[local-name(.)='Assertion']",
        digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
        transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', 'http://www.w3.org/2001/10/xml-exc-c14n#'],
      });
      sig.canonicalizationAlgorithm = 'http://www.w3.org/2001/10/xml-exc-c14n#';
      sig.signatureAlgorithm = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256';
      sig.computeSignature(assertion, { prefix: 'ds', location: { reference: "//*[local-name(.)='Issuer']", action: 'after' } });
      const response =
        `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="_${randomUUID()}" Version="2.0" IssueInstant="${now.toISOString()}" Destination="${opts.acs}" InResponseTo="${opts.inResponseTo}">` +
        `<saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${entityId}</saml:Issuer>` +
        `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>` +
        sig.getSignedXml() +
        `</samlp:Response>`;
      return Buffer.from(response).toString('base64');
    },
    async otherKey() {
      return (await generate([{ name: 'commonName', value: 'attacker.example' }], { keySize: 2048 })).private;
    },
  };
}
