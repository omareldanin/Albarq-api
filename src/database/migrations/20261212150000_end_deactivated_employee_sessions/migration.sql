-- Employees deactivated before session versions existed still hold working
-- logins (tokens last up to ACCESS_TOKEN_EXPIRES_IN): end them now.
UPDATE "User" u
SET "sessionVersion" = u."sessionVersion" + 1,
    "refreshTokens" = '{}',
    "fcm" = ''
FROM "Employee" e
WHERE e."id" = u."id" AND e."deleted" = true;
