import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { AccountRole } from '../common/enums/account-role.enum';
import { CreateTrainerDto } from './dto/create-trainer.dto';
import { UpdateTrainerDto } from './dto/update-trainer.dto';
import { TrainerProfilesService } from './trainer-profiles.service';

@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth('jwt')
@Controller('trainers')
export class TrainerProfilesController {
  constructor(private readonly trainersService: TrainerProfilesService) {}

  @Get()
  list(@Query('active') active?: string) {
    const parsed = active === undefined ? undefined : active === 'true';
    return this.trainersService.listWithPhotos(parsed);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.trainersService.getWithPhoto(id);
  }

  @Post()
  @Roles(AccountRole.ADMIN)
  create(@Body() dto: CreateTrainerDto) {
    return this.trainersService.create(dto);
  }

  @Patch(':id')
  @Roles(AccountRole.ADMIN)
  update(@Param('id') id: string, @Body() dto: UpdateTrainerDto) {
    return this.trainersService.update(id, dto);
  }

  /** The upcoming trainings and template slots that keep the trainer from being deleted. */
  @Get(':id/assignments')
  @Roles(AccountRole.ADMIN)
  assignments(@Param('id') id: string) {
    return this.trainersService.assignments(id);
  }

  /** A soft delete: the trainer is hidden, and everything recorded for them stays. */
  @Delete(':id')
  @Roles(AccountRole.ADMIN)
  remove(@Param('id') id: string) {
    return this.trainersService.remove(id);
  }

  @Post(':id/restore')
  @HttpCode(200)
  @Roles(AccountRole.ADMIN)
  restore(@Param('id') id: string) {
    return this.trainersService.restore(id);
  }
}
