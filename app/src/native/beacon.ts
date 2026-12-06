// Single import point for the local native module, so screens never reach into modules/ directly.
export { default as ImsBeacon } from '../../modules/ims-beacon';
export * from '../../modules/ims-beacon/src/ImsBeacon.types';
