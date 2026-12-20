import { jwtVerify } from 'jose'

export async function verifyAccessJwt(assertion, { issuer, audience }, keySet) {
  const { payload } = await jwtVerify(assertion, keySet, {
    issuer, audience, algorithms: ['RS256'], requiredClaims: ['exp', 'iat', 'sub', 'common_name', 'type'],
  })
  return payload
}
