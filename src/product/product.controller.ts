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
import {
  CreateProductDto,
  ListProductsQueryDto,
  UpdateProductDto,
} from './dto/product';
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
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: { sub: string },
  ) {
    return this.productService.createProduct(data, user.sub, file);
  }
  // ?page=&limit= (até 50) &q= (pesquisa no nome e na descrição)
  @Get()
  async findAllProducts(@Query() query: ListProductsQueryDto) {
    return this.productService.findAllProducts(query);
  }

  @Get(':id')
  async findProductById(@Param('id', ParseUUIDPipe) id: string) {
    return await this.productService.findProductById(id);
  }

  // Só o dono da loja. Serve também para repor o stock.
  @UseGuards(AuthGuard)
  @Patch(':id')
  @UseInterceptors(FileInterceptor('image', multerConfig))
  async updateProduct(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateProductDto,
    @CurrentUser() user: { sub: string },
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return await this.productService.updateProduct(id, user.sub, body, file);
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
    @Query() query: ListProductsQueryDto,
  ) {
    return await this.productService.findProductsByStoreId(storeId, query);
  }
}
