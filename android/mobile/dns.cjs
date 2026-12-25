module.exports = {
  promises: {
    lookup: async () => {
      throw Object.assign(new Error('当前环境不支持自定义上游 DNS 探测'), { code: 'ENOTSUP' });
    },
  },
};
