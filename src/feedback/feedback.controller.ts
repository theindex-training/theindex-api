import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { AccountRole } from '../common/enums/account-role.enum';
import {
  CreateFeedbackDto,
  FeedbackQueryDto,
  UpdateFeedbackDto,
} from './dto/feedback.dto';
import { FeedbackService } from './feedback.service';

type AuthenticatedRequest = { user: { sub: string } };

/** Every role sends feedback and reads its own; only admins read everyone's and close it. */
@ApiTags('feedback')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth('jwt')
@Roles(AccountRole.ADMIN)
@Controller('feedback')
export class FeedbackController {
  constructor(private readonly service: FeedbackService) {}

  @Post()
  @Roles(AccountRole.ADMIN, AccountRole.TRAINER, AccountRole.TRAINEE)
  create(@Req() req: AuthenticatedRequest, @Body() dto: CreateFeedbackDto) {
    return this.service.create(req.user.sub, dto);
  }

  /** What the signed-in account sent, newest first. */
  @Get('mine')
  @Roles(AccountRole.ADMIN, AccountRole.TRAINER, AccountRole.TRAINEE)
  listMine(@Req() req: AuthenticatedRequest) {
    return this.service.listMine(req.user.sub);
  }

  /** `{ total, limit, offset, rows }`, newest first. */
  @Get()
  list(@Query() query: FeedbackQueryDto) {
    return this.service.list(query);
  }

  @Get(':id')
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.service.get(id);
  }

  /** Addresses, declines or opens again. */
  @Patch(':id')
  update(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateFeedbackDto,
  ) {
    return this.service.update(id, req.user.sub, dto);
  }
}
