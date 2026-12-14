ALTER TABLE "TaigaCard" ADD COLUMN "tasksMessageId" TEXT;
ALTER TABLE "TaigaCard" ADD COLUMN "tasksDigest" TEXT;
ALTER TABLE "TaigaCard" ADD COLUMN "categoryTagged" BOOLEAN NOT NULL DEFAULT false;
