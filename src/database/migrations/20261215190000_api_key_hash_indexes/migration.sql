-- API key lookups (isApiClient / isApiCompany) by hash.
CREATE INDEX IF NOT EXISTS "Client_apiKeyHash_idx" ON "Client"("apiKeyHash");
CREATE INDEX IF NOT EXISTS "Company_apiKeyHash_idx" ON "Company"("apiKeyHash");
