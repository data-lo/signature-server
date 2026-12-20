import { Module } from '@nestjs/common';

import { AccountModule } from 'src/account/account.module';

import { DocumentReviewerService } from './document-reviewer.service';

@Module({
  imports: [AccountModule],
  providers: [DocumentReviewerService],
  exports: [DocumentReviewerService],
})
export class DocumentReviewerModule {}
