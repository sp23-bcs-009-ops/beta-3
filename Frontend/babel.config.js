module.exports = function (api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
    // Reanimated 4 ships its Babel plugin from react-native-worklets.
    // (react-native-reanimated/plugin is only a deprecated re-export.)
    plugins: ['react-native-worklets/plugin'],
  };
};
