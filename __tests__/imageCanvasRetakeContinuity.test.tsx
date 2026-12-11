import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ImageCanvas from '@/components/ImageCanvas';
import { LocaleProvider } from '@/lib/i18n';

afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});

describe('Retake native video continuity',()=>{
  it('keeps the player and poster when toggling at the current position, but still seeks a different position',()=>{
    vi.stubGlobal('ResizeObserver',class {observe() {} disconnect() {}});
    vi.stubGlobal('requestAnimationFrame',vi.fn(()=>1));
    vi.stubGlobal('cancelAnimationFrame',vi.fn());
    vi.spyOn(HTMLMediaElement.prototype,'pause').mockImplementation(()=>{});
    vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockImplementation((()=>({drawImage:vi.fn()})) as unknown as typeof HTMLCanvasElement.prototype.getContext);
    vi.spyOn(HTMLCanvasElement.prototype,'toDataURL').mockReturnValue('data:image/jpeg;base64,poster');
    const poster=vi.fn();
    const surface=(time?:number,token=0)=><LocaleProvider><ImageCanvas timeline={['__VIDEO__']} currentIndex={0} onIndexChange={vi.fn()} isEditing={false} isVideoEntry videoUrl="https://example.com/retake-continuity.mp4" onVideoPosterCapture={poster} videoSeekRequest={time === undefined ? undefined : {time,token}} /></LocaleProvider>;
    const view=render(surface());
    const video=view.container.querySelector('video')!;
    expect(video.crossOrigin).toBe('anonymous');
    let position=2;
    const seek=vi.fn((time:number)=>{position=time;});
    Object.defineProperties(video,{duration:{value:30,configurable:true},readyState:{value:4,configurable:true},videoWidth:{value:1280,configurable:true},videoHeight:{value:720,configurable:true},currentTime:{get:()=>position,set:seek,configurable:true}});
    fireEvent.loadedData(video);
    view.rerender(surface(2,1));
    view.rerender(surface(2,2));
    fireEvent.loadedData(video);
    expect(view.container.querySelector('video')).toBe(video);
    expect(seek).not.toHaveBeenCalled();
    expect(poster).toHaveBeenCalledTimes(1);
    view.rerender(surface(5,3));
    expect(seek).toHaveBeenLastCalledWith(5);
  });

  it('plays published Lambda output without requesting CORS for the optional poster capture', () => {
    const object = 'remotionlambda-useast1-abcdefghij/renders/abcdefghij/out.mp4';
    const url = `https://s3.us-east-1.amazonaws.com/${object}`;
    const poster = vi.fn();
    const draw = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
    const { container } = render(<LocaleProvider><ImageCanvas timeline={['__VIDEO__']} currentIndex={0}
      isEditing={false} isVideoEntry onIndexChange={vi.fn()} projectId="project"
      videoUrl={url} videoTaskId="remotion-export-12345678-1234-1234-1234-123456789abc" videoPath={`s3://${object}`}
      videoClipStart={8} videoClipEnd={15} onVideoPosterCapture={poster} /></LocaleProvider>);
    const video = container.querySelector('video')!;
    expect(video.hasAttribute('crossorigin')).toBe(false);
    Object.defineProperty(video, 'videoWidth', { value: 1080 });
    fireEvent.loadedData(video);
    expect(container.querySelector('[data-canvas-ready="true"]')).toBeTruthy();
    expect(draw).not.toHaveBeenCalled();
    expect(poster).not.toHaveBeenCalled();
    fireEvent.error(video);
    expect(container.querySelector('video')?.getAttribute('src')).toBe(`${url}#t=8,15`);
  });
});
