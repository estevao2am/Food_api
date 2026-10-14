import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ProductService } from './product.service';
import { CreateProductDto, UpdateProductDto } from './dto/product';
import { CurrentUser } from '../users/decorator/current-user.decorator';
import { AuthGuard } from '../users/auth.guard';
import { FileInterceptor } from '@nestjs/platform-express';
import { multerConfig } from '../config/multer';

@Controller('product')
export class ProductController {
  constructor(private readonly productService: ProductService) {}

  @UseGuards(AuthGuard)
  @Post()
  @UseInterceptors(FileInterceptor('image', multerConfig))
  async createProduct(
    @Body() data: CreateProductDto,
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser() user: { sub: string },
  ) {
    return this.productService.createProduct(data, user.sub, file);
  }
  @Get()
  async findAllProducts(@Query('page') page = '1') {
    return this.productService.findAllProducts(Number(page));
  }

  @Get(':id')
  async findProductById(@Param('id', ParseUUIDPipe) id: string) {
    return await this.productService.findProductById(id);
  }

  // Só o dono da loja. Serve também para repor o stock.
  @UseGuards(AuthGuard)
  @Patch(':id')
  async updateProduct(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateProductDto,
    @CurrentUser() user: { sub: string },
  ) {
    return await this.productService.updateProduct(id, user.sub, body);
  }

  @UseGuards(AuthGuard)
  @Delete(':id')
  async deleteProduct(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: { sub: string },
  ) {
    return await this.productService.deleteProduct(id, user.sub);
  }

  @Get('store/:storeId')
  async findProductsByStoreId(
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query('page') page = '1',
  ) {
    return await this.productService.findProductsByStoreId(
      storeId,
      Number(page),
    );
  }
}
