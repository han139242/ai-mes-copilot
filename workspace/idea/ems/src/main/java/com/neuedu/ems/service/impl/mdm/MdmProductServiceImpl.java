package com.neuedu.ems.service.impl.mdm;

import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.baomidou.mybatisplus.extension.service.impl.ServiceImpl;
import com.neuedu.ems.course.CourseProductCache;
import com.neuedu.ems.entity.mdm.MdmProduct;
import com.neuedu.ems.mapper.mdm.MdmProductMapper;
import com.neuedu.ems.service.mdm.MdmProductService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.util.List;

/**
 * 产品 Service 实现类。
 */
@Service
public class MdmProductServiceImpl extends ServiceImpl<MdmProductMapper, MdmProduct> implements MdmProductService {
    @Autowired(required = false)
    private CourseProductCache courseProductCache;

    @Override
    public Page<MdmProduct> pageProducts(Integer current, Integer size, String productCode,
                                         String productName, String status) {
        Page<MdmProduct> page = new Page<>(current, size);
        var query = buildProductQuery(productCode, productName, status);
        if (courseProductCache != null && Integer.valueOf(1).equals(current) && Integer.valueOf(200).equals(size)
                && !StringUtils.hasText(productCode) && !StringUtils.hasText(productName) && !StringUtils.hasText(status)) {
            return courseProductCache.getOptions(() -> baseMapper.selectPage(page, query));
        }
        return baseMapper.selectPage(page, query);
    }

    @Override
    public MdmProduct getProductById(Long productId) {
        QueryWrapper<MdmProduct> wrapper = new QueryWrapper<>();
        wrapper.eq("product_id", productId);
        wrapper.eq("deleted_flag", 0);
        return baseMapper.selectOne(wrapper);
    }

    @Override
    @Transactional
    public boolean saveProduct(MdmProduct product) {
        // 新增产品进入受控流程；迁移前历史产品保留原流程，普通 CRUD 不允许撤销登记。
        product.setPreparationControlled(1);
        if (product.getDeletedFlag() == null) {
            product.setDeletedFlag(0);
        }
        return catalogChanged(baseMapper.insert(product) > 0);
    }

    @Override
    @Transactional
    public boolean updateProduct(MdmProduct product) {
        if (product.getProductId() == null) {
            return false;
        }
        product.setDeletedFlag(null);
        product.setPreparationControlled(null);
        return catalogChanged(baseMapper.updateById(product) > 0);
    }

    @Override
    @Transactional
    public boolean removeProductById(Long productId) {
        MdmProduct product = new MdmProduct();
        product.setProductId(productId);
        product.setDeletedFlag(1);
        return catalogChanged(baseMapper.updateById(product) > 0);
    }

    @Override
    public List<MdmProduct> listProducts(String productCode, String productName, String status) {
        return baseMapper.selectList(buildProductQuery(productCode, productName, status));
    }

    private boolean catalogChanged(boolean changed) {
        if (changed && courseProductCache != null) {
            courseProductCache.invalidateAfterProductChange();
        }
        return changed;
    }

    private QueryWrapper<MdmProduct> buildProductQuery(String productCode, String productName, String status) {
        QueryWrapper<MdmProduct> wrapper = new QueryWrapper<>();
        wrapper.eq("deleted_flag", 0);
        if (StringUtils.hasText(productCode)) {
            wrapper.like("product_code", productCode);
        }
        if (StringUtils.hasText(productName)) {
            wrapper.like("product_name", productName);
        }
        if (StringUtils.hasText(status)) {
            wrapper.eq("status", status);
        }
        wrapper.orderByDesc("product_id");
        return wrapper;
    }
}
