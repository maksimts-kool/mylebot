ALTER TABLE "TaigaCard" ALTER COLUMN "authorDiscordId" DROP NOT NULL;

CREATE TABLE "TaigaCardComment" (
  "id" TEXT NOT NULL,
  "taigaCommentId" TEXT NOT NULL,
  "taigaStoryId" INTEGER NOT NULL,
  "cardId" TEXT NOT NULL,
  "discordMessageId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TaigaCardComment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TaigaCardComment_taigaCommentId_key" ON "TaigaCardComment"("taigaCommentId");
CREATE INDEX "TaigaCardComment_taigaStoryId_idx" ON "TaigaCardComment"("taigaStoryId");
CREATE INDEX "TaigaCardComment_cardId_idx" ON "TaigaCardComment"("cardId");
ALTER TABLE "TaigaCardComment" ADD CONSTRAINT "TaigaCardComment_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "TaigaCard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
