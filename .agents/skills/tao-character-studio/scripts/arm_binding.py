"""Infer shoulder, elbow and wrist from isolated arm-layer contours."""
from math import atan2, cos, hypot, sin
from statistics import median

ARM_ROLES = {"arm", "upper_arm", "forearm", "hand"}


def centerline(part, torso, face_width):
    """Use oriented alpha bands so a horizontal arm also gets usable anchors."""
    mask = part.image.getchannel("A")
    mask.thumbnail((144,144))
    x,y,w,h = part.rect
    pixels = [(x+(i%mask.width+.5)*w/mask.width, y+(i//mask.width+.5)*h/mask.height)
              for i,a in enumerate(mask.tobytes()) if a >= 96]
    if len(pixels) < 12:
        return None
    cx,cy = (sum(column)/len(column) for column in zip(*pixels))
    xx = sum((px-cx)**2 for px,py in pixels)
    yy = sum((py-cy)**2 for px,py in pixels)
    xy = sum((px-cx)*(py-cy) for px,py in pixels)
    angle = .5*atan2(2*xy,xx-yy)
    ux,uy = cos(angle),sin(angle)
    entries = sorted(((px-cx)*ux+(py-cy)*uy,px,py) for px,py in pixels)
    lo,hi = entries[len(entries)//40][0], entries[-1-len(entries)//40][0]
    length = hi-lo
    if length < max(12,face_width*.20):
        return None

    def sample(fraction):
        position = lo+length*fraction
        band = [(px,py) for t,px,py in entries if abs(t-position) <= max(2,length*.075)]
        return tuple(map(median,zip(*band))) if band else (cx+position*ux,cy+position*uy)

    shoulder_x = torso[0]
    shoulder_y = torso[1]
    near = lambda point: hypot((point[0]-shoulder_x)*.65,point[1]-shoulder_y)
    forward = near(sample(.07)) <= near(sample(.93))
    return tuple(sample(fraction if forward else 1-fraction) for fraction in (.08,.51,.87))


def arm_anchors(parts, side, candidate, width):
    group = {part.role:part for part in parts
             if part.role in ARM_ROLES and part.side == side and part.visible}
    if "upper_arm" in group and "forearm" in group:
        upper = centerline(group["upper_arm"],candidate,width*.75)
        if upper:
            lower = centerline(group["forearm"],upper[-1],width*.75)
            if lower:
                shoulder,elbow = upper[0],lower[0]
                wrist = lower[-1]
                if "hand" in group:
                    hand = group["hand"]
                    wrist = centerline(hand,wrist,width*.30)
                    wrist = wrist[0] if wrist else lower[-1]
                return shoulder,elbow,wrist
    if "arm" in group:
        return centerline(group["arm"],candidate,width)
    return None
