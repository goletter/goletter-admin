<script setup lang="ts">
import { Page } from '@vben/common-ui';
import { useUserStore } from '@vben/stores';

import { Card, Descriptions, DescriptionsItem } from 'ant-design-vue';

const userStore = useUserStore();
</script>

<template>
  <Page>
    <Card title="商户账号">
      <Descriptions :column="1">
        <DescriptionsItem label="登录账号">{{ userStore.userInfo?.username }}</DescriptionsItem>
        <DescriptionsItem label="姓名">{{ userStore.userInfo?.realName }}</DescriptionsItem>
      </Descriptions>
    </Card>
  </Page>
</template>
