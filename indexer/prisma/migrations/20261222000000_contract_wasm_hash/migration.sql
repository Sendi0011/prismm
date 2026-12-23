-- AlterTable
ALTER TABLE "Contract" ADD COLUMN "wasmHash" TEXT;

-- CreateIndex
CREATE INDEX "Contract_wasmHash_idx" ON "Contract"("wasmHash");
