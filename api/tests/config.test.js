describe('config', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('MONGODB_URI_') || key === 'TEXT_CLUSTER') delete process.env[key];
    }
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  test('picks up MONGODB_URI_2 and MONGODB_URI_10 in numeric order and ignores blanks', () => {
    process.env.MONGODB_URI_10 = 'mongodb://cluster10';
    process.env.MONGODB_URI_2 = 'mongodb://cluster2';
    process.env.MONGODB_URI_3 = '   ';

    const config = require('../src/config');
    expect(config.mongoPoolUris).toEqual(['mongodb://cluster2', 'mongodb://cluster10']);
  });

  test('parses TEXT_CLUSTER with default 1', () => {
    expect(require('../src/config').textCluster).toBe(1);

    jest.resetModules();
    process.env.TEXT_CLUSTER = '2';
    expect(require('../src/config').textCluster).toBe(2);
  });
});
