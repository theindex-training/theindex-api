import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { REACTION_TYPES, type ReactionType } from '../feed-interactions';

/** `PUT /api/feed/posts/:id/reaction`. */
export class ReactDto {
  @ApiProperty({ enum: REACTION_TYPES })
  @IsIn(REACTION_TYPES)
  type!: ReactionType;
}

/** `POST /api/feed/posts/:id/comments`. The text is trimmed and must be 1–500 characters. */
export class CreateCommentDto {
  @ApiProperty({ description: 'Plain text; line breaks are kept.' })
  @IsString()
  // Trimmed in the service; a little room here for surrounding spaces.
  @MaxLength(2000)
  body!: string;

  @ApiPropertyOptional({
    description:
      'The comment replied to (a reply to a reply goes under the same top-level comment).',
  })
  @IsOptional()
  @IsUUID()
  parentId?: string | null;
}

/** `PATCH /api/feed/comments/:id`. */
export class UpdateCommentDto {
  @ApiProperty()
  @IsString()
  @MaxLength(2000)
  body!: string;
}

/** `POST /api/feed/reports/dismiss` (ADMIN). */
export class DismissReportsDto {
  @ApiProperty()
  @IsUUID()
  postId!: string;

  @ApiPropertyOptional({ description: "A comment's reports; else the post's." })
  @IsOptional()
  @IsUUID()
  commentId?: string | null;
}
