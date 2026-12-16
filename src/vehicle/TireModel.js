/**
 * Combined-slip tire model built on a normalized Pacejka "magic formula" curve.
 *
 * Longitudinal slip ratio and lateral slip angle are normalized by their
 * peak values, combined into a single slip magnitude rho, and the total
 * force is distributed back along the slip direction. This means a spinning
 * or locked tire loses lateral grip (power oversteer, handbrake turns) in a
 * physically consistent way.
 */
export class TireModel {
  constructor(params) {
    this.p = params;
    const C = params.shapeC;
    this.C = C;
    // Choose B so the curve peaks exactly at rho = 1.
    this.B = Math.tan(Math.PI / (2 * C));
  }

  /** Normalized curve: 0 at rho=0, 1 at rho=1, sin(C*pi/2) when sliding. */
  curve(rho) {
    return Math.sin(this.C * Math.atan(this.B * rho));
  }

  /**
   * Secant of the curve: curve(rho)/rho. Always positive and finite, used
   * to linearize the force around the current slip for implicit integration.
   */
  secant(rho) {
    if (rho < 1e-4) return this.B * this.C;
    return this.curve(rho) / rho;
  }

  /** Effective friction coefficient accounting for load sensitivity. */
  frictionCoefficient(load, nominalLoad, surfaceGrip) {
    const over = Math.max(0, load / nominalLoad - 1);
    return this.p.mu * surfaceGrip * Math.max(0.6, 1 - this.p.loadSensitivity * over);
  }
}
