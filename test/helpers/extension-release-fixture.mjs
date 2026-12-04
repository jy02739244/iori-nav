export function extensionRelease(version = '2.0.10') {
  return {
    tag_name: `extension-v${version}`,
    draft: false,
    prerelease: false,
    assets: [{ name: 'iori-nav-chrome.zip', state: 'uploaded' }],
  };
}
