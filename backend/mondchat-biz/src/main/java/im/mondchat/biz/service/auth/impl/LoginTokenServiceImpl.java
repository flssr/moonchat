package im.mondchat.biz.service.auth.impl;

import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.MACSigner;
import com.nimbusds.jose.crypto.MACVerifier;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.config.AuthProperties;
import im.mondchat.biz.service.auth.LoginTokenService;
import java.nio.charset.StandardCharsets;
import java.text.ParseException;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Date;
import org.springframework.stereotype.Service;

@Service
public class LoginTokenServiceImpl implements LoginTokenService {

    private final MACSigner signer;
    private final MACVerifier verifier;
    private final Duration ttl;
    private final String issuer;
    private final String audience;

    public LoginTokenServiceImpl(AuthProperties properties) {
        byte[] secret = properties.jwtSecret().getBytes(StandardCharsets.UTF_8);
        try {
            this.signer = new MACSigner(secret);
            this.verifier = new MACVerifier(secret);
        } catch (JOSEException e) {
            throw new IllegalStateException("登录 JWT 密钥不足 256 位", e);
        }
        this.ttl = properties.loginTokenTtl();
        this.issuer = properties.issuer();
        this.audience = properties.audience();
    }

    @Override
    public Issued issue(long accountId) {
        return issue(accountId, false);
    }

    @Override
    public Issued issueAgent(long accountId) {
        return issue(accountId, true);
    }

    private Issued issue(long accountId, boolean agent) {
        Instant expiresAt = Instant.now().plus(ttl).truncatedTo(ChronoUnit.SECONDS);
        JWTClaimsSet claims = new JWTClaimsSet.Builder()
                .subject(Long.toString(accountId))
                .issuer(issuer)
                .audience(audience)
                .claim("source", agent ? "agent" : "owner")
                .expirationTime(Date.from(expiresAt))
                .build();
        SignedJWT jwt = new SignedJWT(new JWSHeader(JWSAlgorithm.HS256), claims);
        try {
            jwt.sign(signer);
        } catch (JOSEException e) {
            throw new IllegalStateException("签登录 JWT 失败", e);
        }
        return new Issued(jwt.serialize(), expiresAt);
    }

    @Override
    public Verified verify(String token) {
        try {
            SignedJWT jwt = SignedJWT.parse(token);
            JWTClaimsSet claims = jwt.getJWTClaimsSet();
            Date expiration = claims.getExpirationTime();
            boolean fresh = expiration != null && expiration.toInstant().isAfter(Instant.now());
            boolean expectedAlgorithm =
                    JWSAlgorithm.HS256.equals(jwt.getHeader().getAlgorithm());
            if (!expectedAlgorithm
                    || !fresh
                    || !jwt.verify(verifier)
                    || !issuer.equals(claims.getIssuer())
                    || claims.getAudience() == null
                    || !claims.getAudience().contains(audience)) {
                throw ApiException.unauthenticated();
            }
            String source = claims.getStringClaim("source");
            return new Verified(Long.parseLong(claims.getSubject()), "agent".equals(source));
        } catch (ParseException | JOSEException | NumberFormatException e) {
            throw ApiException.unauthenticated();
        }
    }
}
